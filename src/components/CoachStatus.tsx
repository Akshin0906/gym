import { CircleAlert, Dumbbell, LoaderCircle, Wifi, WifiOff } from 'lucide-react'
import type { CoachConversationState } from '../lib/chatTypes'
import type { CoachLiveContext } from '../lib/chatContext'

export function CoachStatus({
  remote,
  context,
  loading,
}: {
  remote: CoachConversationState | null
  context: CoachLiveContext | null
  loading: boolean
}) {
  const active = context?.activeWorkout ?? null
  const setCount =
    active?.exercises.reduce((sum, exercise) => sum + exercise.sets.length, 0) ?? 0
  const queued = (remote?.counts.queued ?? 0) > 0
  const processing = (remote?.counts.processing ?? 0) > 0
  const working = queued || processing
  const online = remote?.bridge?.online === true
  const workLabel = online ? (processing ? 'Thinking' : 'Queued') : 'Waiting for Mac'

  return (
    <div className="coach-context w-full max-w-md mx-auto shrink-0 px-4 py-1 flex items-center gap-2 overflow-x-auto">
      <span>
        {active ? (
          <>
            <Dumbbell size={16} />
            <span className="max-w-32 truncate">{active.name}</span>
            <span className="nums text-[var(--color-fg-faint)]">· {setCount} {setCount === 1 ? 'set' : 'sets'}</span>
          </>
        ) : (
          <>
            <CircleAlert size={12} className="text-[var(--color-fg-faint)]" />
            No active workout
          </>
        )}
      </span>
      <span className={online ? 'coach-online' : undefined}>
        {remote ? (online ? <Wifi size={15} /> : <WifiOff size={15} />) : <CircleAlert size={15} />}
        {remote ? (online ? 'Coach online' : 'Coach offline') : loading ? 'Checking Coach…' : 'Coach status unavailable'}
      </span>
      {working && (
        <span className="coach-working">
          {online ? (
            <LoaderCircle size={12} className="animate-spin" />
          ) : (
            <WifiOff size={12} />
          )}
          {workLabel}
        </span>
      )}
    </div>
  )
}
