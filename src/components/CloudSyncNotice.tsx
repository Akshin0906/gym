import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { liveQuery } from 'dexie'
import { CloudOff } from 'lucide-react'
import { getLocalSyncState } from '../db/repositories/syncState'
import type { LocalSyncState } from '../db/types'
import {
  CoachReservationActiveError,
  isCloudConfigured,
  subscribeCloudSyncStatus,
} from '../lib/cloud'

const SYNC_GRACE_MS = 15 * 60 * 1000
const reservationMessage = new CoachReservationActiveError().message
const refreshEvents = ['online', 'offline', 'storage', 'focus'] as const

export function CloudSyncNotice() {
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
        setMessage(state.pendingSince != null ? 'Pair this device to sync your changes.' : null)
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

  if (!message) return null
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
