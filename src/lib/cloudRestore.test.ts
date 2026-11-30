import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../db/schema'
import { buildExportPayload, type ExportPayload } from '../db/repositories/exportImport'
import { createProgram } from '../db/repositories/programs'
import { advanceAuthEpoch, getLocalSyncState } from '../db/repositories/syncState'
import { listPendingCoachActionResults } from '../db/repositories/chatActions'
import {
  cancelCloudSnapshotRestore,
  getCloudSyncStatus,
  hasPendingCloudSnapshotSync,
  prepareCloudSnapshotRestore,
  recoverCloudSnapshot,
  restoreCloudSnapshot,
  syncCloudSnapshotNow,
  syncPendingLocalChanges,
  uploadCloudSnapshot,
} from './cloud'

const LAST_RETRY = 'workout-tracker:pendingCloudSnapshot'

function snapshotServer(payload: ExportPayload) {
  const remote = { version: 140 as number | null, payload, puts: 0 }
  vi.stubGlobal('fetch', async (url: string, options: RequestInit = {}) => {
    expect(url).toBe('/api/cloud/snapshot')
    expect(options.credentials).toBe('include')
    if (options.method === 'PUT') {
      remote.puts++
      remote.version = 160
      remote.payload = JSON.parse(String(options.body))
    }
    if (remote.version === null) return Response.json({}, { status: 404 })
    return Response.json({ snapshot: { updatedAt: remote.version, payload: remote.payload } })
  })
  return remote
}

const receipt = {
  proposalId: 'proposal',
  appliedAt: 10,
  sourceStateHash: 'a'.repeat(64),
  resultJson: JSON.stringify({
    proposalId: 'proposal',
    appliedAt: 10,
    sourceStateHash: 'a'.repeat(64),
    replayed: false,
    syncPending: true,
    changes: [{ type: 'create_program', label: 'Saved program' }],
  }),
}

describe('restoring the paired cloud copy', () => {
  let cloudData: ExportPayload

  beforeEach(async () => {
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    })
    vi.stubGlobal('window', new EventTarget())
    localStorage.setItem('workout-tracker:cloudAuthPaired', '1')
    await Promise.all(db.tables.map((table) => table.clear()))
    cloudData = await buildExportPayload()
    cloudData.data.workoutSessions.push({
      id: 'from-phone', sessionTemplateId: null, programId: null, name: 'Saved workout',
      programName: null, exerciseSnapshot: [], startedAt: 100, completedAt: 120,
    })
  })

  afterEach(() => vi.unstubAllGlobals())

  it('replaces the local database only on confirmation, then resumes from a clean watermark', async () => {
    await createProgram('Previous local program')
    localStorage.setItem(LAST_RETRY, JSON.stringify({ id: 'old', trigger: 'manual', queuedAt: 1 }))
    cloudData.data.chatActionReceipts.push(receipt)
    const remote = snapshotServer(cloudData)
    const preview = await prepareCloudSnapshotRestore()
    expect(preview).toMatchObject({ workoutCount: 1, localWorkoutCount: 0, hasUnsyncedChanges: true })
    expect(await db.programs.count()).toBe(1)
    await expect(syncPendingLocalChanges()).resolves.toBe('deferred_restore')
    await expect(uploadCloudSnapshot('chat_action_applied')).rejects.toThrow('review')
    await restoreCloudSnapshot(preview)
    expect(await db.programs.count()).toBe(0)
    expect(await db.workoutSessions.get('from-phone')).toBeTruthy()
    expect(await listPendingCoachActionResults()).toEqual([])
    expect(await db.chatActionReceipts.get(receipt.proposalId)).toMatchObject({ sourceStateHash: receipt.sourceStateHash })
    const state = await getLocalSyncState()
    expect(state.syncedRevision).toBe(state.localRevision)
    expect(state.lastSyncedCloudUpdatedAt).toBe(remote.version)
    expect(getCloudSyncStatus().lastSnapshotUploadAt).toBeNull()
    expect(hasPendingCloudSnapshotSync()).toBe(false)
    await expect(syncPendingLocalChanges()).resolves.toBe('up_to_date')
    expect(remote.puts).toBe(0)
    // Model an interruption between the IndexedDB commit and localStorage cleanup.
    localStorage.setItem(LAST_RETRY, JSON.stringify({ id: 'old', trigger: 'manual', queuedAt: 1 }))
    await expect(recoverCloudSnapshot()).resolves.toBe(false)
    expect(hasPendingCloudSnapshotSync()).toBe(false)
    expect(remote.puts).toBe(0)
    await createProgram('After restore')
    await expect(syncPendingLocalChanges()).resolves.toBe('uploaded')
    expect(remote.payload.data.workoutSessions).toHaveLength(1)
    expect(remote.payload.data.programs[0]?.name).toBe('After restore')
  })

  it('leaves a preview read-only and lets a canceled review resume local sync', async () => {
    await createProgram('Local')
    const remote = snapshotServer(cloudData)
    const preview = await prepareCloudSnapshotRestore()
    cancelCloudSnapshotRestore(preview)
    await expect(restoreCloudSnapshot(preview)).rejects.toThrow('Review')
    expect(await db.workoutSessions.count()).toBe(0)
    expect(remote.puts).toBe(0)
    await expect(syncPendingLocalChanges()).resolves.toBe('uploaded')
  })

  it.each(['local edit', 'session change', 'cloud change', 'cloud gone'] as const)(
    'preserves local data when a %s intervenes', async (change) => {
      const remote = snapshotServer(cloudData)
      const preview = await prepareCloudSnapshotRestore()
      if (change === 'local edit') await createProgram('Intervening edit')
      if (change === 'session change') await advanceAuthEpoch()
      if (change === 'cloud change') remote.version = 205
      if (change === 'cloud gone') remote.version = null
      const previous = await buildExportPayload()
      const beforeState = await getLocalSyncState()
      await expect(restoreCloudSnapshot(preview)).rejects.toThrow(/changed/)
      expect((await buildExportPayload()).data).toEqual(previous.data)
      expect(await getLocalSyncState()).toEqual(beforeState)
      expect(remote.puts).toBe(0)
    },
  )

  it('rejects missing, malformed, or unauthenticated snapshots without touching local programs', async () => {
    await createProgram('Local')
    const remote = snapshotServer(cloudData)
    remote.version = null
    await expect(prepareCloudSnapshotRestore()).rejects.toThrow('no cloud workout copy')
    remote.version = 120
    remote.payload.data.workoutSessions[0].programId = 'missing'
    await expect(prepareCloudSnapshotRestore()).rejects.toThrow('missing program')
    vi.stubGlobal('fetch', async () => Response.json({}, { status: 401 }))
    await expect(prepareCloudSnapshotRestore()).rejects.toThrow('not paired')
    expect(await db.programs.count()).toBe(1)
    expect(await db.workoutSessions.count()).toBe(0)
  })

  it('keeps an unpublished Coach receipt even if it appeared while reviewing', async () => {
    snapshotServer(cloudData)
    const preview = await prepareCloudSnapshotRestore()
    await db.chatActionReceipts.add(receipt)
    await expect(restoreCloudSnapshot(preview)).rejects.toThrow('pending Coach change')
    expect(await listPendingCoachActionResults()).toHaveLength(1)
    expect(await db.workoutSessions.count()).toBe(0)
    await expect(prepareCloudSnapshotRestore()).rejects.toThrow('pending Coach change')
  })

  it('recovers a broken local workout graph and a local Coach receipt already saved in the cloud', async () => {
    const broken = { ...cloudData.data.workoutSessions[0], id: 'broken', programId: 'missing' }
    await db.workoutSessions.add(broken)
    await db.chatActionReceipts.add(receipt)
    cloudData.data.chatActionReceipts.push(receipt)
    const remote = snapshotServer(cloudData)
    const preview = await prepareCloudSnapshotRestore()
    expect(preview.localWorkoutCount).toBe(1)
    await restoreCloudSnapshot(preview)
    expect(await db.workoutSessions.get('broken')).toBeUndefined()
    expect(await db.workoutSessions.get('from-phone')).toBeTruthy()
    expect(await listPendingCoachActionResults()).toEqual([])
    expect(remote.puts).toBe(0)
  })

  it('refuses a preview until an in-flight upload has finished', async () => {
    await createProgram('Pending')
    let finish!: () => void
    const barrier = new Promise<void>((resolve) => { finish = resolve })
    vi.stubGlobal('fetch', async (_url: string, options: RequestInit = {}) => {
      if (options.method === 'PUT') await barrier
      return Response.json({ snapshot: { updatedAt: 155, payload: cloudData } })
    })
    const upload = uploadCloudSnapshot('manual')
    try {
      await expect(prepareCloudSnapshotRestore()).rejects.toThrow('in progress')
    } finally {
      finish()
      await upload
    }
    const preview = await prepareCloudSnapshotRestore()
    cancelCloudSnapshotRestore(preview)
  })

  it('protects an existing cloud history from Sync now on a newly paired device', async () => {
    const remote = snapshotServer(cloudData)
    await expect(syncCloudSnapshotNow()).resolves.toBe('up_to_date')
    expect(remote.puts).toBe(0)
    expect(remote.payload.data.workoutSessions).toHaveLength(1)
    expect(await db.workoutSessions.count()).toBe(0)
    expect(hasPendingCloudSnapshotSync()).toBe(false)
    remote.version = null
    await expect(syncCloudSnapshotNow()).resolves.toBe('uploaded')
    expect(remote.puts).toBe(1)
  })

  it('leaves a concurrently created cloud copy alone on a clean-device retry', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({}, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ error: 'snapshot_version_changed' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ snapshot: { updatedAt: 187, payload: cloudData } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(syncCloudSnapshotNow()).resolves.toBe('up_to_date')
    const puts = fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT')
    expect(puts).toHaveLength(1)
    expect(new Headers(puts[0][1]?.headers).get('X-Snapshot-Base-Updated-At')).toBe('none')
    expect(hasPendingCloudSnapshotSync()).toBe(false)
    expect((await getLocalSyncState()).lastSyncedCloudUpdatedAt).toBeNull()
  })

  it('keeps a newer cloud copy after a clean device re-pairs', async () => {
    const remote = snapshotServer(cloudData)
    await createProgram('Earlier local plan')
    await syncPendingLocalChanges()
    remote.payload = cloudData
    remote.version = 180
    await advanceAuthEpoch()
    await expect(recoverCloudSnapshot()).resolves.toBe(false)
    await expect(syncCloudSnapshotNow()).resolves.toBe('up_to_date')
    expect(remote.puts).toBe(1)
    const preview = await prepareCloudSnapshotRestore()
    expect(preview.hasUnsyncedChanges).toBe(false)
    await restoreCloudSnapshot(preview)
    expect(await db.programs.count()).toBe(0)
    expect(await db.workoutSessions.get('from-phone')).toBeTruthy()
  })

  it.each([true, false])('retries an ambiguous pre-upgrade device (legacy retry marker %s)', async (hasMarker) => {
    await createProgram('Legacy local plan')
    await advanceAuthEpoch()
    const state = await getLocalSyncState()
    const { pendingSince: _oldFeature, ...legacy } = state
    await db.syncState.put(legacy)
    if (hasMarker) {
      localStorage.setItem(LAST_RETRY, JSON.stringify({ id: 'legacy', trigger: 'manual', queuedAt: 1 }))
    }
    const remote = snapshotServer(cloudData)
    await expect(recoverCloudSnapshot()).resolves.toBe(true)
    expect(remote.puts).toBe(1)
    expect(remote.payload.data.programs[0]?.name).toBe('Legacy local plan')
    expect(hasPendingCloudSnapshotSync()).toBe(false)
    expect((await getLocalSyncState()).pendingSince).toBeNull()
  })
})
