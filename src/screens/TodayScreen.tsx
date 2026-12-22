import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { format } from 'date-fns'
import {
  ChevronDown,
  ChevronRight,
  MessageCircle,
  Play,
  Plus,
  Sparkles,
  Zap,
} from 'lucide-react'
import { CloudSyncNotice } from '../components/CloudSyncNotice'
import { ErrorAlert, LoadFailure } from '../components/Feedback'
import { CoachLink, Header, SettingsLink } from '../components/Header'
import { QuickAiNoteCard } from '../components/QuickAiNoteCard'
import { RecommendationBanner } from '../components/RecommendationBanner'
import { Muscle, sessionMuscle } from '../components/TrainingArt'
import '../today.css'
import { TodaySkeleton } from '../components/Skeleton'
import { getExercisesByIds } from '../db/repositories/exercises'
import {
  getActiveProgram,
  getSessionsForProgram,
  getTemplateExercises,
} from '../db/repositories/programs'
import {
  getLastCompletedSessionForProgram,
  getResumableSession,
  SessionTemplateUnavailableError,
  startSession,
  UnfinishedWorkoutError,
} from '../db/repositories/sessions'
import type {
  Program,
  SessionTemplate,
  TemplateExercise,
  WorkoutSession,
} from '../db/types'
import { useActiveWorkout } from '../store/activeWorkout'
import { useTimer } from '../store/timer'

interface WorkoutPlan {
  template: SessionTemplate
  program: Program
  rows: (Pick<TemplateExercise, 'id' | 'targetSets' | 'targetRepRange'> & {
    name: string
  })[]
}

async function loadPlan(
  template: SessionTemplate,
  program: Program,
): Promise<WorkoutPlan> {
  // The compound template/order index already returns the intended order.
  const exercises = await getTemplateExercises(template.id)
  const names = await getExercisesByIds(exercises.map((row) => row.exerciseId))
  return {
    template,
    program,
    rows: exercises.map((row) => ({
      id: row.id,
      name: names.get(row.exerciseId)?.name ?? 'Unknown exercise',
      targetSets: row.targetSets,
      targetRepRange: row.targetRepRange,
    })),
  }
}

export function TodayScreen() {
  const navigate = useNavigate()
  const { setActiveSession } = useActiveWorkout()
  const stopRest = useTimer((s) => s.stop)
  const [state, setState] = useState<{
    resumable: WorkoutSession | null
    program: Program | null
    sessions: SessionTemplate[]
    plan: WorkoutPlan | null
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoadError(null)
    try {
      const resumable = (await getResumableSession()) ?? null
      const program = (await getActiveProgram()) ?? null
      let sessions: SessionTemplate[] = []
      let plan: WorkoutPlan | null = null
      if (program) {
        sessions = (await getSessionsForProgram(program.id)).sort(
          (a, b) => a.order - b.order,
        )
        if (!resumable && sessions.length > 0) {
          const lastCompleted = await getLastCompletedSessionForProgram(
            program.id,
          )
          const last = sessions.findIndex(
            (s) => s.id === lastCompleted?.sessionTemplateId,
          )
          plan = await loadPlan(sessions[(last + 1) % sessions.length], program)
        }
      }
      setState({ resumable, program, sessions, plan })
    } catch (err) {
      // Without this, a rejected read left the skeleton on screen forever.
      setLoadError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    void load()
    const onVis = () => {
      if (document.visibilityState === 'visible') void load()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [load])

  async function resume() {
    if (!state?.resumable || busy) return
    setBusy(true)
    setActiveSession(state.resumable.id)
    navigate('/workout')
  }

  async function startWorkout(plan: WorkoutPlan | null) {
    if (busy) return
    setBusy(true)
    setError(null)
    const template = plan?.template ?? null
    const program = plan?.program ?? null
    try {
      let id: string
      try {
        id = await startSession(template, program)
      } catch (err) {
        if (!(err instanceof UnfinishedWorkoutError)) throw err
        const confirmed = confirm(
          'End the unfinished workout (or discard it if it is empty) and start a new workout?',
        )
        if (!confirmed) {
          setBusy(false)
          return
        }
        stopRest()
        id = await startSession(template, program, { resolveExisting: true })
      }
      setActiveSession(id)
      navigate('/workout')
    } catch (err) {
      // A rejected Dexie transaction would otherwise leave the button stuck
      // disabled with an unhandled rejection and no feedback.
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
      if (err instanceof SessionTemplateUnavailableError) void load()
    }
  }

  const header = (
    <CloudSyncNotice
      renderHeader={(deviceStatus) => (
        <Header
          title="Today"
          subtitle={format(new Date(), 'EEEE, MMMM d')}
          right={
            <>
              {deviceStatus}
              <CoachLink />
              <SettingsLink />
            </>
          }
        />
      )}
    />
  )

  if (state === null) {
    return (
      <>
        {header}
        {loadError ? (
          <LoadFailure
            message={`Could not load today's workout: ${loadError}`}
            onRetry={() => void load()}
          />
        ) : (
          <TodaySkeleton />
        )}
      </>
    )
  }

  return (
    <>
      {header}
      <div className="today max-w-md mx-auto">
        {state.resumable ? (
          <section
            className="card today-hero"
            aria-labelledby="today-primary-heading"
          >
            <SessionTitle label="In progress" name={state.resumable.name}>
              {state.resumable.programName && (
                <p>{state.resumable.programName}</p>
              )}
            </SessionTitle>
            <button
              type="button"
              onClick={() => void resume()}
              disabled={busy}
              className="btn-primary w-full"
            >
              <Play size={17} fill="currentColor" /> Resume
            </button>
          </section>
        ) : state.plan ? (
          <PlanCard
            key={state.plan.template.id}
            plan={state.plan}
            busy={busy}
            onStart={() => void startWorkout(state.plan)}
          />
        ) : (
          <GetStartedCard
            hasEmptyProgram={state.program !== null}
            busy={busy}
            onCreateProgram={() => navigate('/programs')}
            onStartEmpty={() => void startWorkout(null)}
          />
        )}

        {error && (
          <div className="mt-3">
            <ErrorAlert message={error} />
          </div>
        )}

        {state.sessions.length > 1 && (
          <details className="today-sessions" open>
            <summary>
              Or pick a session <ChevronDown size={17} aria-hidden />
            </summary>
            <ul className="card">
              {state.sessions.map((session) => (
                <li key={session.id}>
                  <button
                    type="button"
                    className="today-row"
                    aria-label={session.name}
                    onClick={() => navigate(`/preview/${session.id}`)}
                    disabled={busy}
                  >
                    <Muscle type={sessionMuscle(session.name)} size={54} />
                    <span className="today-row-copy">
                      {session.name}
                      <SessionExercises id={session.id} />
                    </span>
                    <span className="today-play">
                      <Play size={17} fill="currentColor" />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
        {(state.resumable || state.plan) && (
          <button
            type="button"
            onClick={() => void startWorkout(null)}
            disabled={busy}
            className="today-empty"
          >
            <Plus size={18} aria-hidden /> Start empty workout
          </button>
        )}
        <RecommendationBanner />
        <div className="card today-tools">
          <button
            type="button"
            onClick={() => navigate('/coach')}
            aria-label="Ask Coach"
            className="today-row"
          >
            <span className="today-icon">
              <MessageCircle size={21} aria-hidden />
            </span>
            <span className="today-row-copy">
              Ask Coach{' '}
              <Sparkles
                size={14}
                className="inline text-purple-300"
                aria-hidden
              />
              <small>
                Adjust your day, swap an exercise, or build a workout
              </small>
            </span>
            <ChevronRight size={18} aria-hidden />
          </button>
          <QuickAiNoteCard />
        </div>
      </div>
    </>
  )
}

// Missing preview text should never stop someone opening a session.
function SessionExercises({ id }: { id: string }) {
  const [names, setNames] = useState('')
  useEffect(() => {
    let cancelled = false
    async function readNames() {
      const rows = await getTemplateExercises(id)
      const exercises = await getExercisesByIds(
        rows.map((row) => row.exerciseId),
      )
      if (!cancelled) {
        setNames(
          rows
            .map((row) => exercises.get(row.exerciseId)?.name)
            .filter(Boolean)
            .join(', '),
        )
      }
    }
    void readNames().catch(() => {
      /* The session name is still available. */
    })
    return () => {
      cancelled = true
    }
  }, [id])
  return names ? <small>{names}</small> : null
}

function SessionTitle({
  label,
  name,
  children,
}: {
  label: string
  name: string
  children?: React.ReactNode
}) {
  return (
    <div className="today-title">
      <div>
        <span>
          <Zap size={16} fill="currentColor" /> {label}
        </span>
        <h2 id="today-primary-heading">{name}</h2>
        {children}
      </div>
      <Muscle type={sessionMuscle(name)} size={110} />
    </div>
  )
}

const PREVIEW_ROWS = 4

function PlanCard({
  plan,
  busy,
  onStart,
}: {
  plan: WorkoutPlan
  busy: boolean
  onStart: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const { template, program, rows } = plan
  const sets = rows.reduce((sum, row) => sum + row.targetSets, 0)
  const visibleRows = expanded ? rows : rows.slice(0, PREVIEW_ROWS)

  return (
    <section
      className="card today-hero"
      aria-labelledby="today-primary-heading"
    >
      <SessionTitle label="Next up" name={template.name}>
        <details className="today-targets">
          <summary>
            <span className="nums">
              <span className="block">{program.name}</span>
              <span>
                {rows.length} {rows.length === 1 ? 'exercise' : 'exercises'} ·{' '}
                {sets} {sets === 1 ? 'set' : 'sets'}
              </span>
            </span>
            <ChevronDown size={15} aria-hidden />
          </summary>
          {rows.length === 0 ? (
            <p className="text-sm text-[var(--color-fg-dim)]">
              No exercises planned yet. You can add them during the workout.
            </p>
          ) : (
            <ol
              id="today-exercises"
              className="nums"
              aria-label="Planned exercises"
            >
              {visibleRows.map((row, index) => (
                <li
                  key={row.id}
                  className="flex min-h-[43px] items-center gap-1.5 py-2 border-t border-[var(--color-border)]"
                >
                  <span
                    aria-hidden
                    className="min-w-5 text-xs text-[var(--color-fg-dim)]"
                  >
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <span className="flex-1 text-[15px] font-medium tracking-[-0.25px] [overflow-wrap:anywhere]">
                    {row.name}
                  </span>
                  <span className="max-w-[40%] text-right text-xs text-[var(--color-fg-dim)] [overflow-wrap:anywhere]">
                    {row.targetRepRange.trim()
                      ? `${row.targetSets} × ${row.targetRepRange}`
                      : `${row.targetSets} ${row.targetSets === 1 ? 'set' : 'sets'}`}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {rows.length > PREVIEW_ROWS && (
            <button
              type="button"
              onClick={() => setExpanded((value) => !value)}
              aria-expanded={expanded}
              aria-controls="today-exercises"
              className="flex min-h-11 w-full items-center justify-center gap-1 text-sm font-medium text-[var(--color-fg-dim)]"
            >
              {expanded ? 'Show less' : `Show all ${rows.length} exercises`}
              <ChevronDown
                size={16}
                aria-hidden
                className={expanded ? 'rotate-180' : ''}
              />
            </button>
          )}
        </details>
      </SessionTitle>
      <button
        type="button"
        onClick={onStart}
        disabled={busy}
        className="btn-primary w-full text-base"
      >
        <Play size={17} aria-hidden fill="currentColor" />{' '}
        {busy ? 'Starting…' : 'Start workout'}
      </button>
    </section>
  )
}

// First-run entry point. Without an active program the old screen only offered
// a sentence pointing at another tab; this gives the two real next steps.
function GetStartedCard({
  hasEmptyProgram,
  busy,
  onCreateProgram,
  onStartEmpty,
}: {
  hasEmptyProgram: boolean
  busy: boolean
  onCreateProgram: () => void
  onStartEmpty: () => void
}) {
  return (
    <section
      className="card today-hero today-start"
      aria-labelledby="today-primary-heading"
    >
      <SessionTitle
        label="Get started"
        name={
          hasEmptyProgram ? 'Add a session to your program' : 'Create a program'
        }
      />
      <p>
        {hasEmptyProgram
          ? 'Add a session to see your next workout here.'
          : 'Plan your weekly sessions or start logging a workout now.'}
      </p>
      <button
        type="button"
        onClick={onCreateProgram}
        className="btn-primary w-full mt-5 text-base"
      >
        <Plus size={18} />
        {hasEmptyProgram ? 'Edit program' : 'Create a program'}
      </button>
      <button
        type="button"
        onClick={onStartEmpty}
        disabled={busy}
        className="btn-ghost w-full justify-center mt-2 text-sm"
      >
        <Play size={16} fill="currentColor" /> Start empty workout
      </button>
    </section>
  )
}
