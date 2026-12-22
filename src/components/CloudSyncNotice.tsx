import { type ReactNode, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { liveQuery } from 'dexie'
import { CloudOff } from 'lucide-react'
import { AccessibleDialog } from './AccessibleDialog'
import { getLocalSyncState } from '../db/repositories/syncState'
import type { LocalSyncState } from '../db/types'
import {
  CoachReservationActiveError,
  SnapshotHistoryConflictError,
  isCloudConfigured,
  subscribeCloudSyncStatus,
} from '../lib/cloud'

const SYNC_GRACE_MS = 15 * 60 * 1000
const reservationMessage = new CoachReservationActiveError().message
const snapshotConflictMessage = new SnapshotHistoryConflictError().message
const refreshEvents = ['online', 'offline', 'storage', 'focus'] as const

// One subscription drives both the compact header status and the warning
// below it. A healthy local-only workout doesn't need a warning card.
export function CloudSyncNotice({
  renderHeader,
}: {
  renderHeader?: (deviceStatus: ReactNode) => ReactNode
}) {
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    let state: LocalSyncState | undefined
    let timer: ReturnType<typeof setTimeout> | undefined

    function refresh() {
      clearTimeout(timer)
      if (!state || state.pendingSince === null) {
        setMessage(null)
        return
      }
      if (!isCloudConfigured()) {
        setMessage(state.pendingSince != null ? 'local' : null)
        return
      }
      if (state.lastSyncError === snapshotConflictMessage) {
        setMessage(snapshotConflictMessage)
        return
      }
      if (
        navigator.onLine !== false &&
        state.failedAttempts >= 2 &&
        state.nextAutoAttemptAt !== null &&
        state.lastSyncError &&
        state.lastSyncError !== reservationMessage
      ) {
        setMessage('Repeated upload attempts failed. You can retry in Settings.')
        return
      }
      if (state.pendingSince === undefined) {
        setMessage(null)
        return
      }
      // Normal queues debounce, wait for a reconnect, or yield to the Coach.
      const remaining = state.pendingSince + SYNC_GRACE_MS - Date.now()
      if (remaining <= 0) {
        setMessage(
          navigator.onLine === false
            ? 'Reconnect to the internet to sync your changes.'
            : 'Sync is taking longer than usual. Check the connection in Settings.',
        )
        return
      }
      timer = setTimeout(refresh, Math.min(remaining, SYNC_GRACE_MS))
      setMessage(null)
    }

    // liveQuery follows committed revisions and upload outcomes across tabs.
    const subscription = liveQuery(getLocalSyncState).subscribe({
      next(nextState) {
        state = nextState
        refresh()
      },
      error() {
        state = undefined
        refresh()
      },
    })
    const stopCloud = subscribeCloudSyncStatus(refresh)
    for (const event of refreshEvents) {
      window.addEventListener(event, refresh)
    }
    document.addEventListener('visibilitychange', refresh)
    return () => {
      subscription.unsubscribe()
      stopCloud()
      clearTimeout(timer)
      for (const event of refreshEvents) {
        window.removeEventListener(event, refresh)
      }
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])

  const deviceStatus = message === 'local' ? <LocalDeviceStatus /> : null
  return (
    <>
      {renderHeader ? renderHeader(deviceStatus) : deviceStatus}
      {message && message !== 'local' && (
        <div className="max-w-md mx-auto px-3.5 pt-4">
          <SyncWarning message={message} />
        </div>
      )}
    </>
  )
}

function LocalDeviceStatus() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className="flex items-center min-h-11 gap-1.5 px-1 text-[var(--color-fg-dim)]"
      >
        <CloudOff size={15} aria-hidden="true" />
        <span className="text-xs font-medium">On this device only</span>
      </button>
      <AccessibleDialog
        open={open}
        onClose={() => setOpen(false)}
        labelledBy="device-status-title"
        describedBy="device-status-description"
        overlayClassName="items-center justify-center px-4"
        className="card w-full max-w-sm space-y-3 p-5"
      >
        <h2 id="device-status-title" className="font-bold text-lg">On this device only</h2>
        <p id="device-status-description" className="text-sm text-[var(--color-fg-dim)]">
          Pair this device in Settings to sync your workouts.
        </p>
        <div className="flex gap-2">
          <Link to="/settings" className="btn-primary flex-1" onClick={() => setOpen(false)}>
            Open Settings
          </Link>
          <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>
            Close
          </button>
        </div>
      </AccessibleDialog>
    </>
  )
}

function SyncWarning({ message }: { message: string }) {
  return (
    <aside className="card-tight p-4 flex items-start gap-3" role="status">
      <CloudOff
        size={18}
        aria-hidden="true"
        className="shrink-0 mt-0.5 text-[var(--color-accent)]"
      />
      <div>
        <h3 className="font-semibold text-sm">Changes waiting for cloud sync</h3>
        <p className="text-xs text-[var(--color-fg-dim)] mt-1">{message}</p>
        <Link to="/settings" className="inline-block mt-2 text-sm underline">
          Open Settings
        </Link>
      </div>
    </aside>
  )
}
