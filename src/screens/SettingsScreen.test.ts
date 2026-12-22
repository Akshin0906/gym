import { describe, expect, it } from 'vitest'
import type { CloudSyncStatus } from '../lib/cloud'
import { cloudSyncErrorMessage } from './SettingsScreen'

const status: CloudSyncStatus = {
  lastSnapshotUploadAt: null,
  lastSnapshotUpdatedAt: null,
  lastSnapshotTrigger: null,
  lastSnapshotError: 'Network unavailable',
}

describe('cloud sync diagnostics', () => {
  it('shows the saved upload failure while the device is paired', () => {
    expect(cloudSyncErrorMessage(true, status)).toBe(
      'Cloud sync failed: Network unavailable',
    )
  })

  it('does not show stale cloud errors after the device is unpaired', () => {
    expect(cloudSyncErrorMessage(false, status)).toBeNull()
  })
})
