import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearRetiredLocalState } from './storage'

describe('retired local state', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('only discards retired keys and is safe to repeat', () => {
    const retained = [
      'workout-tracker:cloudAuthPaired',
      'workout-tracker:cloudSyncStatus',
      'workout-tracker:ouraTokenOther',
      'unrelated',
    ]
    const keys = new Set([
      ...retained,
      'workout-rest-timer',
      'workout-tracker:ouraToken',
      'workout-tracker:ouraTokenExpiresAt',
      'workout-tracker:ouraClientId',
      'workout-tracker:ouraOAuthState',
    ])
    vi.stubGlobal('localStorage', { removeItem: (key: string) => keys.delete(key) })
    clearRetiredLocalState()
    clearRetiredLocalState()
    expect([...keys]).toEqual(retained)
  })

  it('allows startup when browser storage is blocked', () => {
    vi.stubGlobal('localStorage', {
      removeItem() { throw new Error('Storage unavailable') },
    })
    expect(clearRetiredLocalState).not.toThrow()
  })
})
