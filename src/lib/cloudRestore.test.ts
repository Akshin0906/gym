import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../db/schema'
import { buildExportPayload, type ExportPayload } from '../db/repositories/exportImport'
import { createProgram } from '../db/repositories/programs'
import { advanceAuthEpoch, getLocalSyncState } from '../db/repositories/syncState'
import { listPendingCoachActionResults } from '../db/repositories/chatActions'
import {
  cancelCloudSnapshotRestore,
  downloadCloudRestoreBackup,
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

function snapshotServer(payload: ExportPayload, recover?: (body: unknown) => Response | Promise<Response>) {
  const remote = { version: 140 as number | null, payload, puts: 0 }
  vi.stubGlobal('fetch', async (url: string, options: RequestInit = {}) => {
    expect(options.credentials).toBe('include')
    if (url === '/api/chat/proposals/recover-unpublished' && recover) {
      expect(options.method).toBe('POST')
      return recover(JSON.parse(String(options.body)))
    }
    expect(url).toBe('/api/cloud/snapshot')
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

  it.each(['manual', 'chat_action_applied'] as const)('acknowledges a committed %s PUT after a lost response without overwriting it', async (trigger) => {
    await createProgram('Local program')
    if (trigger === 'chat_action_applied') await db.chatActionReceipts.add(receipt)
    let saved: ExportPayload | null = null
    let puts = 0
    vi.stubGlobal('fetch', async (_url: string, options: RequestInit = {}) => {
      if (options.method === 'PUT') {
        puts++
        saved = JSON.parse(String(options.body)) as ExportPayload
        // The server stores the full snapshot but the phone gets no usable acknowledgement.
        if (trigger === 'manual') throw new TypeError('Connection lost')
        return Response.json({ snapshot: {} })
      }
      return saved
        ? Response.json({ snapshot: { updatedAt: 180, payload: { ...saved, exportedAt: 1 } } })
        : Response.json({}, { status: 404 })
    })
    await expect(uploadCloudSnapshot(trigger)).rejects.toThrow(trigger === 'manual' ? 'Connection lost' : 'invalid snapshot version')
    expect((await getLocalSyncState()).lastSyncedCloudUpdatedAt).toBeNull()
    await expect(uploadCloudSnapshot(trigger)).resolves.toEqual({ updatedAt: 180 })
    const state = await getLocalSyncState()
    expect(state.syncedRevision).toBe(state.localRevision)
    expect(state.lastSyncedCloudUpdatedAt).toBe(180)
    expect(state.lastSyncError).toBeNull()
    expect(hasPendingCloudSnapshotSync()).toBe(false)
    expect(puts).toBe(1)
  })

  it('preserves the local Coach receipt when the two histories differ', async () => {
    await createProgram('Changed by Coach')
    await db.chatActionReceipts.add(receipt)
    const remote = snapshotServer(cloudData)
    await expect(uploadCloudSnapshot('chat_action_applied')).rejects.toThrow('cloud copy changed')
    const preview = await prepareCloudSnapshotRestore()
    expect(preview.unpublishedCoachChanges).toBe(1)
    await expect(restoreCloudSnapshot(preview)).rejects.toThrow('Save the device backup')
    cancelCloudSnapshotRestore(preview)
    expect((await buildExportPayload()).data.chatActionReceipts).toEqual([receipt])
    expect((await db.programs.toArray())[0]?.name).toBe('Changed by Coach')
    expect(remote.puts).toBe(0)
  })

  it('leaves a preview read-only and keeps unpaired local work after cancellation', async () => {
    await createProgram('Local')
    const remote = snapshotServer(cloudData)
    const preview = await prepareCloudSnapshotRestore()
    cancelCloudSnapshotRestore(preview)
    await expect(restoreCloudSnapshot(preview)).rejects.toThrow('Review')
    expect(await db.workoutSessions.count()).toBe(0)
    expect(remote.puts).toBe(0)
    await expect(syncPendingLocalChanges()).rejects.toThrow('cloud copy changed')
    expect((await db.programs.toArray())[0]?.name).toBe('Local')
    expect(remote.puts).toBe(0)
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
    const nextPreview = await prepareCloudSnapshotRestore()
    expect(nextPreview.unpublishedCoachChanges).toBe(1)
    cancelCloudSnapshotRestore(nextPreview)
  })

  it('recognizes an already published Coach change while keeping a different local workout pending', async () => {
    await createProgram('Local workout edits')
    await db.chatActionReceipts.add(receipt)
    cloudData.data.chatActionReceipts.push(receipt)
    const remote = snapshotServer(cloudData)
    const before = await getLocalSyncState()
    await expect(uploadCloudSnapshot('chat_action_applied')).resolves.toEqual({ updatedAt: remote.version })
    expect(await getLocalSyncState()).toEqual(before)
    expect(remote.puts).toBe(0)
    await expect(syncPendingLocalChanges()).resolves.toBe('deferred_coach_reservation')
  })

  it('refuses a conflicting published Coach record with the same ID', async () => {
    await db.chatActionReceipts.add(receipt)
    cloudData.data.chatActionReceipts.push({ ...receipt, resultJson: receipt.resultJson.replace('Saved program', 'Another program') })
    snapshotServer(cloudData)
    await expect(prepareCloudSnapshotRestore()).rejects.toThrow('different record')
    expect(await listPendingCoachActionResults()).toHaveLength(1)
  })

  it.each(['success', 'owner conflict', 'newer cloud', 'new local edit', 'ack lost'] as const)(
    'fences recovery after the device backup is downloaded and confirmed: %s',
    async (outcome) => {
      const download = vi.fn()
      vi.stubGlobal('document', {
        createElement: () => ({ click: download }),
        body: { appendChild: vi.fn(), removeChild: vi.fn() },
      })
      const snapshots: Blob[] = []
      const blobs = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
        snapshots.push(blob as Blob)
        return 'blob:device-backup'
      })
      try {
        await createProgram('Phone only')
        await db.chatActionReceipts.add(receipt)
        let calls = 0
        const remote = snapshotServer(cloudData, async (body) => {
          expect(body).toEqual({ proposalIds: ['proposal'], snapshotUpdatedAt: 140 })
          calls++
          if (outcome === 'owner conflict') return Response.json({ error: 'foreign_reservation' }, { status: 409 })
          if (outcome === 'newer cloud') remote.version = 160
          if (outcome === 'ack lost' && calls === 1) throw new TypeError('Connection lost')
          return Response.json({ recovered: true })
        })
        const preview = await prepareCloudSnapshotRestore()
        await expect(restoreCloudSnapshot(preview, { deviceBackupSaved: true })).rejects.toThrow('Save the device backup')
        downloadCloudRestoreBackup(preview)
        const file = JSON.parse(await snapshots[0].text()) as ExportPayload
        expect(file.data.programs.map((row) => row.name)).toEqual(['Phone only'])
        expect(file.data.chatActionReceipts).toEqual([receipt])
        expect(download).toHaveBeenCalledOnce()
        await expect(restoreCloudSnapshot(preview)).rejects.toThrow('Save the device backup')
        if (outcome === 'new local edit') await createProgram('Edited since download')
        const restore = restoreCloudSnapshot(preview, { deviceBackupSaved: true })
        if (outcome === 'success') {
          await restore
        } else {
          await expect(restore).rejects.toThrow()
          expect(await db.chatActionReceipts.get(receipt.proposalId)).toEqual(receipt)
          expect((await db.programs.toArray()).some((row) => row.name === 'Phone only')).toBe(true)
        }
        if (outcome === 'ack lost') {
          const retry = await prepareCloudSnapshotRestore()
          downloadCloudRestoreBackup(retry)
          await restoreCloudSnapshot(retry, { deviceBackupSaved: true })
        }
        if (outcome === 'success' || outcome === 'ack lost') {
          expect(await listPendingCoachActionResults()).toEqual([])
          expect(await db.workoutSessions.get('from-phone')).toBeTruthy()
        }
        expect(calls).toBe(outcome === 'new local edit' ? 0 : outcome === 'ack lost' ? 2 : 1)
        expect(remote.puts).toBe(0)
      } finally {
        blobs.mockRestore()
      }
    },
  )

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
      if (options.method !== 'PUT') return Response.json({}, { status: 404 })
      await barrier
      return Response.json({ snapshot: { updatedAt: 155, payload: cloudData } })
    })
    const upload = uploadCloudSnapshot('manual')
    try {
      await expect(prepareCloudSnapshotRestore()).rejects.toThrow('in progress')
    } finally {
      finish()
      await upload
    }
    snapshotServer(cloudData)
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
    remote.version = null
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

  it.each([true, false])('preserves both histories for an ambiguous pre-upgrade device (legacy retry marker %s)', async (hasMarker) => {
    await createProgram('Legacy local plan')
    await advanceAuthEpoch()
    const state = await getLocalSyncState()
    const { pendingSince: _oldFeature, ...legacy } = state
    await db.syncState.put(legacy)
    if (hasMarker) {
      localStorage.setItem(LAST_RETRY, JSON.stringify({ id: 'legacy', trigger: 'manual', queuedAt: 1 }))
    }
    const remote = snapshotServer(cloudData)
    await expect(recoverCloudSnapshot()).rejects.toThrow('cloud copy changed')
    expect(remote.puts).toBe(0)
    expect((await db.programs.toArray())[0]?.name).toBe('Legacy local plan')
    expect(remote.payload.data.workoutSessions[0]?.id).toBe('from-phone')
    expect(hasPendingCloudSnapshotSync()).toBe(true)
  })
})
