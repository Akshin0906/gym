// A restore preview stays read-only until confirmation. While it is open,
// keep scheduled/Coach uploads from replacing the very snapshot being reviewed.
// Web Locks extend the guard to other tabs of the same installed app.
const LOCK = 'workout-tracker:cloud-snapshot'
let reviewing = false
let uploads = 0

export class SnapshotReviewActiveError extends Error {
  constructor() {
    super('Finish reviewing the cloud restore before syncing.')
  }
}

export async function withSnapshotUploadLock<T>(upload: () => Promise<T>): Promise<T> {
  if (reviewing) throw new SnapshotReviewActiveError()
  uploads += 1
  try {
    const locks = typeof window === 'undefined' ? undefined : window.navigator?.locks
    if (!locks) return await upload()
    return await locks.request(LOCK, { mode: 'shared', ifAvailable: true }, (lock) => {
      if (!lock) throw new SnapshotReviewActiveError()
      return upload()
    })
  } finally {
    uploads -= 1
  }
}

export async function beginSnapshotReview(): Promise<() => void> {
  const busy = 'A cloud operation is in progress. Try restoring again when it finishes.'
  if (reviewing || uploads > 0) throw new Error(busy)
  reviewing = true
  try {
    const locks = typeof window === 'undefined' ? undefined : window.navigator?.locks
    const release = locks && await new Promise<() => void>((acquired, reject) => {
      void locks.request(LOCK, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
        if (!lock) throw new Error(busy)
        // Resolving the outer promise hands the caller the release function.
        // The Web Lock callback stays alive until the dialog releases it.
        await new Promise<void>((releaseLock) => acquired(releaseLock))
      }).catch(reject)
    })
    return () => {
      reviewing = false
      release?.()
    }
  } catch (error) {
    reviewing = false
    throw error
  }
}
