import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import { db } from '../db/schema'
import { getCloudSyncStatus, installCloudSync } from './cloud'

afterEach(() => vi.unstubAllGlobals())

it('recovers paired sync on foreground without polling archived memory or briefings', async () => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  const window = new EventTarget()
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }))
  const requests: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(url)
    if (url === '/api/auth/cloud') return Response.json({
      paired: true, device: { id: 'd', name: 'Test', createdAt: 1, lastSeenAt: 1, expiresAt: 2 },
    })
    return new Response(null, { status: 404 })
  })
  await db.open()
  installCloudSync()
  await vi.waitFor(() => expect(requests).toContain('/api/cloud/snapshot'))
  window.dispatchEvent(new Event('focus'))
  await vi.waitFor(() => expect(requests.filter(url => url === '/api/cloud/snapshot')).toHaveLength(2))
  expect(new Set(requests)).toEqual(new Set(['/api/auth/cloud', '/api/cloud/snapshot']))
})

it('ignores obsolete cached diagnostics and retains snapshot errors', () => {
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({
    lastMemoryError: 'obsolete', lastBriefingFetchAt: 5, lastSnapshotError: 'conflict',
  }) })
  const status = getCloudSyncStatus()
  expect(status.lastSnapshotError).toBe('conflict')
  expect(status).not.toHaveProperty('lastMemoryError')
  expect(status).not.toHaveProperty('lastBriefingFetchAt')
})
