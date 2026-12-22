// Older clients read the current cloud version immediately before overwriting it.
// Version 2 identifies writers that remember the version their local data came from.
export const SNAPSHOT_PROTOCOL_HEADER = 'X-Workout-Snapshot-Protocol'
export const SNAPSHOT_PROTOCOL_VERSION = '2'

export function supportsSnapshotWrites(request: Request): boolean {
  return request.headers.get(SNAPSHOT_PROTOCOL_HEADER) === SNAPSHOT_PROTOCOL_VERSION
}
