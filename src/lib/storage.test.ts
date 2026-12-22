import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearLegacyWearableCredentials } from './storage'

describe('retired device credentials', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('only discards the former client’s four keys and is safe to repeat', () => {
    const retained = [
      'workout-tracker:cloudAuthPaired',
      'workout-tracker:cloudSyncStatus',
      'workout-tracker:ouraTokenOther',
      'unrelated',
    ]
    const keys = new Set([
      ...retained,
      'workout-tracker:ouraToken',
      'workout-tracker:ouraTokenExpiresAt',
      'workout-tracker:ouraClientId',
      'workout-tracker:ouraOAuthState',
    ])
    vi.stubGlobal('localStorage', { removeItem: (key: string) => keys.delete(key) })
    clearLegacyWearableCredentials()
    clearLegacyWearableCredentials()
    expect([...keys]).toEqual(retained)
  })

  it('allows startup when browser storage is blocked', () => {
    vi.stubGlobal('localStorage', {
      removeItem() { throw new Error('Storage unavailable') },
    })
    expect(clearLegacyWearableCredentials).not.toThrow()
  })
})
