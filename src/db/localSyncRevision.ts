import type { LocalSyncState } from './types'

// Pure helpers for the device-local sync row. They live apart from
// repositories/syncState.ts, which imports the live `db`, so the schema's own
// upgrade code can use them too: an upgrade transaction must reach the table
// through its `tx`, never through the global database that is still opening.

export const LOCAL_SYNC_STATE_ID = 'local'

export const EMPTY_LOCAL_SYNC_STATE: LocalSyncState = {
  id: LOCAL_SYNC_STATE_ID,
  localRevision: 0,
  syncedRevision: 0,
  pendingSince: null,
  lastMutationAt: null,
  lastSyncedAt: null,
  lastSyncedCloudUpdatedAt: null,
  lastSyncError: null,
  failedAttempts: 0,
  datasetEpoch: 0,
  authEpoch: 0,
  nextAutoAttemptAt: null,
}

// Old rows have no independent record of pending edits. After an auth reset
// their zero watermark is ambiguous. Only infer edits from a known revision
// gap within a session or from a device that has never reset its watermark.
export function localSyncStateWithDefaults(
  row: LocalSyncState | undefined,
): LocalSyncState {
  if (!row) return EMPTY_LOCAL_SYNC_STATE
  let pendingSince = row.pendingSince
  if (pendingSince === undefined) {
    const hasWatermark = row.syncedRevision > 0 || row.lastSyncedAt != null
    if (row.localRevision <= row.syncedRevision) pendingSince = null
    else if (hasWatermark || !row.authEpoch) pendingSince = row.lastMutationAt ?? undefined
  }
  return {
    ...EMPTY_LOCAL_SYNC_STATE,
    ...row,
    pendingSince,
    datasetEpoch: row.datasetEpoch ?? 0,
    authEpoch: row.authEpoch ?? 0,
    nextAutoAttemptAt: row.nextAutoAttemptAt ?? null,
  }
}

// Whether a change the app makes to existing data on its own — not an edit the
// user made — may mark this device as having work for the mirror. True only
// when the device already uploads as a matter of course: it has a watermark in
// its current pairing, or edits are already pending. Otherwise (never synced,
// freshly re-paired and deliberately clean, or an old row whose status is
// unknown) such a bump would make this device push its whole dataset over a
// mirror it has never written, which the pairing rules exist to prevent. The
// change still reaches the mirror with the device's next real upload.
export function mayRecordUnpromptedLocalChange(
  row: LocalSyncState | undefined,
): boolean {
  const current = localSyncStateWithDefaults(row)
  return (
    current.syncedRevision > 0 ||
    current.lastSyncedAt != null ||
    current.pendingSince != null
  )
}

// The row after one trusted local mutation: one revision ahead of whatever the
// mirror has seen, with the pending clock started if it was not already.
export function advancedLocalSyncState(
  row: LocalSyncState | undefined,
  now: number,
): LocalSyncState {
  const current = localSyncStateWithDefaults(row)
  return {
    ...current,
    id: LOCAL_SYNC_STATE_ID,
    localRevision: current.localRevision + 1,
    lastMutationAt: now,
    pendingSince: current.pendingSince ?? now,
    // New work is immediately eligible: backoff exists to stop a failing
    // upload from spinning, not to delay a fresh edit.
    nextAutoAttemptAt: null,
  }
}
