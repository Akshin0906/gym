import { useCallback, useEffect, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronRight,
  Minus,
  Trophy,
} from 'lucide-react'
import { format } from 'date-fns'
import { Header } from './Header'
import { LoadFailure } from './Feedback'
import { SessionFeedback } from './SessionFeedback'
import { setUnfinishedWorkReason } from '../db/repositories/sessions'
import { loadWorkoutSummary } from '../db/repositories/workoutSummary'
import {
  UNFINISHED_WORK_REASONS,
  type PostWorkoutFeedbackV2,
  type SessionPainImpact,
  type SliderValue,
  type UnfinishedWorkNoteV1,
  type UnfinishedWorkReason,
} from '../db/types'
import { LOAD_CONVENTION_SHORT_LABELS } from '../lib/measurement'
import { MUSCLE_COLORS, MUSCLE_LABEL } from '../lib/muscles'
import { UNFINISHED_WORK_REASON_LABELS } from '../lib/unfinishedWork'
import {
  bestPrevious,
  bestTitle,
  durationDeltaText,
  formatTopSet,
  isPositiveVolumeDelta,
  setDeltaText,
  volumeDeltaText,
  type ExerciseTopSetRow,
  type SessionComparison,
  type TrendDirection,
  type WorkoutFacts,
  type WorkoutSummary,
} from '../lib/workoutSummary'

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; summary: WorkoutSummary }
  | { status: 'error'; message: string }

interface Props {
  sessionId: string
  sessionName: string
  programName: string | null
  // Persists the check-in (and queues the sync). Rejecting keeps the user on
  // the check-in with the "workout is saved, but the check-in was not" error.
  onSaveFeedback: (answers: PostWorkoutFeedbackV2) => Promise<void>
  // Navigates away from a session that has already been completed.
  onExit: (path: string) => void
}

export function PostWorkoutFlow({
  sessionId,
  sessionName,
  programName,
  onSaveFeedback,
  onExit,
}: Props) {
  const [phase, setPhase] = useState<'checkin' | 'summary'>('checkin')
  const [feedback, setFeedback] = useState<PostWorkoutFeedbackV2 | null>(null)
  const [load, setLoad] = useState<LoadState>({ status: 'loading' })
  const [unfinishedWork, setUnfinishedWork] = useState<
    UnfinishedWorkNoteV1 | null
  >(null)

  const fetchSummary = useCallback(async () => {
    setLoad({ status: 'loading' })
    try {
      const summary = await loadWorkoutSummary(sessionId)
      setUnfinishedWork(summary.unfinishedWork)
      setLoad({ status: 'ready', summary })
    } catch (err) {
      setLoad({
        status: 'error',
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }, [sessionId])

  useEffect(() => {
    void fetchSummary()
  }, [fetchSummary])

  async function handleSave(answers: PostWorkoutFeedbackV2) {
    await onSaveFeedback(answers)
    setFeedback(answers)
    setPhase('summary')
    scrollToTop()
  }

  function handleSkip() {
    setPhase('summary')
    scrollToTop()
  }

  const subtitle = programName ?? 'Freestyle session'
  const summary = load.status === 'ready' ? load.summary : null

  if (phase === 'checkin') {
    return (
      <>
        <Header title={sessionName} subtitle={subtitle} />
        <div className="px-4 py-5 space-y-4 max-w-md mx-auto">
          <Hero title="Workout saved" summary={summary} />
          {load.status === 'error' ? (
            <LoadFailure
              message={`Could not load the workout totals: ${load.message}`}
              onRetry={() => void fetchSummary()}
            />
          ) : (
            <FactTiles facts={summary?.facts ?? null} comparison={null} />
          )}
          <SessionFeedback
            initialAnswers={feedback}
            onSave={handleSave}
            onSkip={handleSkip}
          />
        </div>
      </>
    )
  }

  return (
    <>
      <Header
        title={sessionName}
        subtitle={subtitle}
        right={
          <button
            type="button"
            onClick={() => onExit('/')}
            className="btn-primary"
          >
            Done
          </button>
        }
      />
      <div className="px-4 py-5 space-y-4 max-w-md mx-auto">
        <Hero title="Workout complete" summary={summary} />
        {load.status === 'error' ? (
          <LoadFailure
            message={`Could not load the workout summary: ${load.message}`}
            onRetry={() => void fetchSummary()}
          />
        ) : summary === null ? (
          <FactTiles facts={null} comparison={null} />
        ) : (
          <SummaryBody
            summary={summary}
            unfinishedWork={unfinishedWork}
            onReasonChange={async (reason) => {
              const note = await setUnfinishedWorkReason(sessionId, reason)
              setUnfinishedWork(note)
            }}
          />
        )}

        <CheckInRecap
          feedback={feedback}
          onEdit={() => {
            setPhase('checkin')
            scrollToTop()
          }}
        />

        {summary?.nextUp && (
          <button
            type="button"
            onClick={() => onExit(`/preview/${summary.nextUp?.templateId}`)}
            className="card w-full px-4 py-3.5 min-h-11 flex items-center justify-between gap-3 text-left hover:bg-[var(--color-surface-2)] transition-colors"
          >
            <span className="flex flex-col gap-1 min-w-0">
              <span className="text-[11px] font-bold uppercase tracking-widest text-[var(--color-fg-faint)]">
                Next up
              </span>
              <span className="text-[17px] font-bold truncate">
                {summary.nextUp.name}
              </span>
            </span>
            <ChevronRight
              size={18}
              aria-hidden
              className="shrink-0 text-[var(--color-fg-faint)]"
            />
          </button>
        )}

        <button
          type="button"
          onClick={() => onExit(`/history/${sessionId}`)}
          className="btn-ghost w-full justify-center text-sm"
        >
          View full session
        </button>
      </div>
    </>
  )
}

// The app scrolls inside <main id="main-content">, not the window, so a phase
// change has to reset that element to show the new phase from the top.
function scrollToTop() {
  document.getElementById('main-content')?.scrollTo?.({ top: 0 })
}

function timeRange(startedAt: number, completedAt: number): string {
  const sameMeridiem = format(startedAt, 'a') === format(completedAt, 'a')
  const sameDay = format(startedAt, 'yyyy-MM-dd') === format(completedAt, 'yyyy-MM-dd')
  const start = sameMeridiem && sameDay ? format(startedAt, 'h:mm') : format(startedAt, 'h:mm a')
  const end = sameDay ? format(completedAt, 'h:mm a') : format(completedAt, 'EEE h:mm a')
  return `${format(startedAt, 'EEE, MMM d')} · ${start} – ${end}`
}

function Hero({
  title,
  summary,
}: {
  title: string
  summary: WorkoutSummary | null
}) {
  return (
    <div className="flex items-center gap-3">
      <CheckCircle2
        size={36}
        strokeWidth={2}
        aria-hidden
        className="shrink-0 text-[var(--color-accent)]"
      />
      <div className="min-w-0">
        <h2 className="text-[22px] font-bold leading-tight">{title}</h2>
        {summary && (
          <p className="mt-0.5 text-[13px] text-[var(--color-fg-dim)] nums">
            {timeRange(summary.facts.startedAt, summary.facts.completedAt)}
          </p>
        )}
      </div>
    </div>
  )
}

function FactTiles({
  facts,
  comparison,
}: {
  facts: WorkoutFacts | null
  comparison: SessionComparison | null
}) {
  const setsCaption =
    facts === null
      ? ''
      : facts.plannedSets !== null
        ? `of ${facts.plannedSets} planned`
        : `${facts.exerciseCount} ${facts.exerciseCount === 1 ? 'exercise' : 'exercises'}`
  const volume = facts?.volume
  return (
    <div className="grid grid-cols-3 gap-2">
      <FactTile
        label="Duration"
        value={facts ? String(facts.durationMinutes) : '—'}
        caption={facts?.durationMinutes === 1 ? 'minute' : 'minutes'}
        delta={
          comparison
            ? { text: durationDeltaText(comparison.durationDeltaMinutes), accent: false }
            : null
        }
      />
      <FactTile
        label="Working sets"
        value={facts ? String(facts.workingSets) : '—'}
        caption={setsCaption}
        delta={
          comparison
            ? { text: setDeltaText(comparison.workingSetDelta), accent: false }
            : null
        }
      />
      <FactTile
        label="Volume"
        value={
          volume && volume.countedSets > 0 ? volume.tonnage.toLocaleString() : '—'
        }
        caption="lb·reps"
        delta={
          comparison
            ? comparison.volumeDelta === null
              ? { text: 'Not comparable', accent: false }
              : {
                  text: volumeDeltaText(comparison.volumeDelta),
                  accent: isPositiveVolumeDelta(comparison.volumeDelta),
                }
            : null
        }
      />
      {volume && (volume.excludedSets > 0 || volume.assumedUnitSets > 0) && (
        <p className="col-span-3 text-xs text-[var(--color-fg-dim)]">
          {volume.excludedSets > 0 &&
            `Volume counts ${volume.countedSets} of ${volume.countedSets + volume.excludedSets} logged sets. Only weight in pounds contributes: total weight, or per-dumbbell weight with a recorded dumbbell count. `}
          {volume.assumedUnitSets > 0 &&
            `Pounds assumed for ${volume.assumedUnitSets} ${volume.assumedUnitSets === 1 ? 'set' : 'sets'} with no recorded unit.`}
        </p>
      )}
    </div>
  )
}

function FactTile({
  label,
  value,
  caption,
  delta,
}: {
  label: string
  value: string
  caption: string
  delta: { text: string; accent: boolean } | null
}) {
  return (
    <div className="card p-3 min-w-0">
      {/* "Working sets" wraps to two lines at phone width. Reserving that
          height on every tile keeps the three numbers on one baseline. */}
      <p className="min-h-[25px] text-[10px] font-bold uppercase tracking-wider leading-tight text-[var(--color-fg-faint)]">
        {label}
      </p>
      <p
        className={`mt-2 font-bold leading-none nums whitespace-nowrap ${
          // Step down for long totals so "12,345" still fits a 375px screen.
          value.length <= 5
            ? 'text-[26px]'
            : value.length <= 7
              ? 'text-[22px]'
              : 'text-lg'
        }`}
      >
        {value}
      </p>
      <p className="mt-1.5 text-xs text-[var(--color-fg-dim)] nums truncate">
        {caption}
      </p>
      {delta && (
        <p
          className={`mt-2 pt-2 border-t border-[var(--color-border)] text-xs nums ${
            delta.accent
              ? 'font-semibold text-[var(--color-accent)]'
              : 'text-[var(--color-fg-dim)]'
          }`}
        >
          {delta.text}
        </p>
      )}
    </div>
  )
}

function SummaryBody({
  summary,
  unfinishedWork,
  onReasonChange,
}: {
  summary: WorkoutSummary
  unfinishedWork: UnfinishedWorkNoteV1 | null
  onReasonChange: (reason: UnfinishedWorkReason | null) => Promise<void>
}) {
  const { comparison } = summary
  return (
    <>
      <div className="space-y-2">
        <FactTiles facts={summary.facts} comparison={comparison} />
        {comparison && (
          <p className="px-0.5 text-xs text-[var(--color-fg-faint)] nums">
            Compared with your last {comparison.sessionName} ·{' '}
            {format(comparison.completedAt, 'EEE, MMM d')}
          </p>
        )}
      </div>

      {summary.bests.length > 0 && (
        <section className="card p-4 space-y-3" aria-labelledby="bests-title">
          <div className="flex items-center justify-between">
            <h2
              id="bests-title"
              className="text-[11px] font-bold uppercase tracking-widest text-[var(--color-accent)]"
            >
              Bests today
            </h2>
            <span className="min-w-[22px] h-[22px] px-[7px] rounded-full bg-[var(--color-accent-soft)] text-xs font-bold flex items-center justify-center nums">
              {summary.bests.length}
            </span>
          </div>
          <ul className="divide-y divide-[var(--color-border)]">
            {summary.bests.map((best) => (
              <li
                key={best.exerciseId}
                className="flex items-center gap-3 py-3 first:pt-0 last:pb-0"
              >
                <span className="w-9 h-9 shrink-0 rounded-[10px] bg-[var(--color-accent-soft)] grid place-items-center">
                  <Trophy
                    size={18}
                    aria-hidden
                    className="text-[var(--color-accent)]"
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-semibold leading-tight">
                    {best.exerciseName}
                  </p>
                  <p className="mt-0.5 text-[13px] text-[var(--color-fg-dim)] nums">
                    {bestTitle(best)}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-[17px] font-bold nums">
                    {formatTopSet(best.set)}
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--color-fg-faint)] nums">
                    {bestPrevious(best)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {summary.exercises.length > 0 && (
        <section className="card px-4 pt-4 pb-1" aria-labelledby="topsets-title">
          <table className="w-full table-fixed border-collapse">
            <caption className="caption-bottom py-2 text-left text-xs text-[var(--color-fg-dim)]">
              Last shows your top set from the previous workout with a working set of that exercise.
            </caption>
            <colgroup>
              <col />
              <col className="w-[4.25rem]" />
              <col className="w-[4.25rem]" />
              <col className="w-9" />
            </colgroup>
            <thead>
              <tr>
                <th
                  scope="col"
                  className="pb-2.5 text-left align-bottom"
                >
                  <h2
                    id="topsets-title"
                    className="text-[11px] font-bold uppercase tracking-widest text-[var(--color-fg-faint)]"
                  >
                    Top sets
                  </h2>
                </th>
                <th
                  scope="col"
                  className="pb-2.5 text-right align-bottom text-[10px] font-bold uppercase tracking-wider text-[var(--color-fg-faint)]"
                >
                  Today
                </th>
                <th
                  scope="col"
                  className="pb-2.5 text-right align-bottom text-[10px] font-bold uppercase tracking-wider text-[var(--color-fg-faint)]"
                >
                  Last
                </th>
                <th scope="col" className="pb-2.5">
                  <span className="sr-only">Change</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {summary.exercises.map((row) => (
                <TopSetRow key={row.exerciseId} row={row} />
              ))}
            </tbody>
          </table>
        </section>
      )}

      {summary.firstTimeCount > 0 && (
        <p className="px-0.5 text-[13px] leading-relaxed text-[var(--color-fg-dim)]">
          {firstTimeSentence(summary.firstTimeCount, summary.exercises.length)}
        </p>
      )}

      {summary.unfinishedSetTotal > 0 && (
        <UnfinishedPrompt
          count={summary.unfinishedSetTotal}
          note={unfinishedWork}
          onChange={onReasonChange}
        />
      )}

      {summary.weekly.length > 0 && (
        <section className="card px-4 pt-4 pb-1.5" aria-labelledby="week-title">
          <div className="flex items-baseline justify-between pb-1.5">
            <h2
              id="week-title"
              className="text-[11px] font-bold uppercase tracking-widest text-[var(--color-fg-faint)]"
            >
              This week so far
            </h2>
            <span className="text-xs text-[var(--color-fg-faint)]">
              direct working sets
            </span>
          </div>
          <ul>
            {summary.weekly.map((row) => (
              <li
                key={row.muscle}
                className="flex items-center justify-between gap-3 min-h-11 border-t border-[var(--color-border)]"
              >
                <span className="flex items-center gap-2.5 text-[15px] font-semibold">
                  <span
                    aria-hidden
                    className="w-2 h-2 rounded-full"
                    style={{ background: MUSCLE_COLORS[row.muscle] }}
                  />
                  {MUSCLE_LABEL[row.muscle]}
                </span>
                <span className="flex items-baseline gap-2.5 nums">
                  <span className="text-[13px] font-semibold text-[var(--color-accent)]">
                    +{row.today} today
                  </span>
                  <span className="text-[15px] font-bold">
                    {row.week}
                    <span className="sr-only"> this week</span>
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

const NUMBER_WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine']

export function firstTimeSentence(count: number, total: number): string {
  const tail = 'Next time you log them, this screen shows what changed.'
  if (count === total) {
    return total === 1
      ? 'This exercise is new, so there is nothing to compare yet. Next time you log it, this screen shows what changed.'
      : `All of these are new, so there is nothing to compare yet. ${tail}`
  }
  if (count === 1) {
    return 'One of these is new, so there is nothing to compare for it yet. Next time you log it, this screen shows what changed.'
  }
  const word = count < NUMBER_WORDS.length ? NUMBER_WORDS[count] : String(count)
  return `${word} of these are new, so there is nothing to compare yet. ${tail}`
}

function setCountText(row: ExerciseTopSetRow): string {
  if (row.plannedSets !== null) {
    return `${row.workingSets} of ${row.plannedSets} sets`
  }
  return `${row.workingSets} ${row.workingSets === 1 ? 'set' : 'sets'}`
}

function TopSetRow({ row }: { row: ExerciseTopSetRow }) {
  const short =
    row.convention !== null &&
    row.convention !== 'total' &&
    row.convention !== 'unknown'
      ? LOAD_CONVENTION_SHORT_LABELS[row.convention]
      : null
  const shortOfPlan =
    row.plannedSets !== null && row.workingSets < row.plannedSets
  return (
    <tr className="border-t border-[var(--color-border)]">
      <th scope="row" className="py-3 pr-2 text-left font-normal align-middle">
        <span className="block text-[15px] font-semibold leading-tight break-words">
          {row.exerciseName}
        </span>
        <span
          className={`block mt-0.5 text-xs nums ${
            shortOfPlan
              ? 'text-[var(--color-fg)]'
              : 'text-[var(--color-fg-faint)]'
          }`}
        >
          {setCountText(row)}
          {short && ` · ${short}`}
        </span>
      </th>
      <td className="py-3 text-right align-middle text-[15px] font-bold nums">
        {row.today ? (
          formatTopSet(row.today)
        ) : (
          <span className="text-xs font-normal text-[var(--color-fg-faint)]">
            Mixed units
          </span>
        )}
      </td>
      <td className="py-3 text-right align-middle nums">
        {row.last.kind === 'compared' ? (
          <span className="text-[13px] text-[var(--color-fg-dim)]">
            {formatTopSet(row.last.top)}
          </span>
        ) : row.last.kind === 'first_time' ? (
          <span className="text-xs font-semibold text-[var(--color-accent)]">
            First time
          </span>
        ) : row.last.kind === 'different_unit' ? (
          <span className="text-xs text-[var(--color-fg-faint)]">
            Different unit
          </span>
        ) : (
          <span className="text-xs text-[var(--color-fg-faint)]">—</span>
        )}
      </td>
      <td className="py-3 pl-2 align-middle">
        {row.last.kind === 'compared' && (
          <TrendMarker trend={row.last.trend} />
        )}
      </td>
    </tr>
  )
}

function TrendMarker({ trend }: { trend: TrendDirection }) {
  const label =
    trend === 'up'
      ? 'Up from last time'
      : trend === 'down'
        ? 'Down from last time'
        : 'Same as last time'
  const Icon = trend === 'up' ? ArrowUp : trend === 'down' ? ArrowDown : Minus
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`w-7 h-7 rounded-full grid place-items-center ${
        trend === 'up'
          ? 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]'
          : trend === 'down'
            ? 'bg-[var(--color-surface-2)] text-[var(--color-fg-dim)]'
            : 'bg-[var(--color-surface-2)] text-[var(--color-fg-faint)]'
      }`}
    >
      <Icon size={14} strokeWidth={2.5} aria-hidden />
    </span>
  )
}

function UnfinishedPrompt({
  count,
  note,
  onChange,
}: {
  count: number
  note: UnfinishedWorkNoteV1 | null
  onChange: (reason: UnfinishedWorkReason | null) => Promise<void>
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function choose(reason: UnfinishedWorkReason | null) {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      await onChange(reason)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="card p-4 space-y-3" aria-labelledby="unfinished-title">
      <div>
        <h2
          id="unfinished-title"
          className="text-[15px] font-semibold leading-snug nums"
        >
          {count} planned {count === 1 ? 'set wasn’t' : 'sets weren’t'} logged
        </h2>
        <p className="mt-0.5 text-[13px] text-[var(--color-fg-dim)]">
          Optional. What got in the way?
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {UNFINISHED_WORK_REASONS.map((reason) => {
          const selected = note?.reason === reason
          return (
            <button
              key={reason}
              type="button"
              disabled={saving}
              aria-pressed={selected}
              onClick={() => void choose(selected ? null : reason)}
              className={`min-h-11 px-3.5 rounded-full border text-sm inline-flex items-center gap-1.5 transition-colors ${
                selected
                  ? 'border-[var(--color-accent)] bg-[var(--color-accent-soft)] text-[var(--color-fg)]'
                  : 'border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-fg)]'
              }`}
            >
              {selected && <Check size={14} aria-hidden />}
              {UNFINISHED_WORK_REASON_LABELS[reason]}
            </button>
          )
        })}
      </div>
      {error && (
        <p role="alert" className="text-xs text-red-400">
          {error}
        </p>
      )}
    </section>
  )
}

const PERFORMANCE_RECAP: Record<SliderValue, string> = {
  1: 'Far below expected',
  2: 'Below expected',
  3: 'As expected',
  4: 'Above expected',
  5: 'Far above expected',
}

const PAIN_RECAP: Record<SessionPainImpact, string> = {
  none: 'No pain',
  present_no_effect: 'Pain, finished normally',
  modified: 'Pain, reduced or modified it',
  stopped: 'Pain, stopped an exercise or the workout',
}

export function checkInRecapText(feedback: PostWorkoutFeedbackV2): string {
  return `${PERFORMANCE_RECAP[feedback.performance]} · Effort ${feedback.sessionRpe} · ${PAIN_RECAP[feedback.painImpact]}`
}

function CheckInRecap({
  feedback,
  onEdit,
}: {
  feedback: PostWorkoutFeedbackV2 | null
  onEdit: () => void
}) {
  return (
    <div className="card-tight py-2.5 pl-3.5 pr-1.5 flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-sm font-semibold">
          {feedback ? 'Check-in saved' : 'Check-in skipped'}
        </p>
        <p className="mt-0.5 text-[13px] text-[var(--color-fg-dim)] nums">
          {feedback
            ? checkInRecapText(feedback)
            : 'Three taps if you change your mind'}
        </p>
      </div>
      <button
        type="button"
        onClick={onEdit}
        aria-label={feedback ? 'Edit check-in' : 'Add check-in'}
        className="shrink-0 min-h-11 px-3 rounded-[10px] text-sm font-semibold text-[var(--color-accent)] hover:bg-[var(--color-surface-2)]"
      >
        {feedback ? 'Edit' : 'Add'}
      </button>
    </div>
  )
}
