import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { ArrowRight, ChevronDown, MessageCircle, Play, Plus, Zap } from 'lucide-react'
import { CloudSyncNotice } from '../components/CloudSyncNotice'
import { ErrorAlert, LoadFailure } from '../components/Feedback'
import { Header, SettingsLink } from '../components/Header'
import { QuickAiNoteCard } from '../components/QuickAiNoteCard'
import { RecommendationBanner } from '../components/RecommendationBanner'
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
  rows: (Pick<TemplateExercise, 'id' | 'targetSets' | 'targetRepRange'> & { name: string })[]
}

async function loadPlan(template: SessionTemplate, program: Program): Promise<WorkoutPlan> {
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
          const last = sessions.findIndex((s) => s.id === lastCompleted?.sessionTemplateId)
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
          right={
            <div className="flex items-center gap-1">
              {deviceStatus}
              <SettingsLink />
            </div>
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
      <div className="px-3.5 pt-[18px] pb-5 max-w-md mx-auto">
        {/* The workout is the reason this screen exists, so it sits above the
            briefing, Coach, and note cards. On a phone those three used to push
            Resume below the fold. */}
        {state.resumable ? (
          <section
            className="relative overflow-hidden rounded-2xl p-5"
            style={{
              background:
                'linear-gradient(135deg, oklch(0.74 0.18 50) 0%, oklch(0.62 0.21 35) 100%)',
              color: 'oklch(0.18 0.04 50)',
            }}
            aria-labelledby="today-primary-heading"
          >
            <span
              aria-hidden
              className="resume-pulse-bar absolute right-0 top-0 bottom-0 w-1"
              style={{ background: 'oklch(0.98 0.05 60 / 0.85)' }}
            />
            <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-widest opacity-80">
              <Zap size={14} strokeWidth={2.5} fill="currentColor" />
              In progress
            </div>
            <h2
              id="today-primary-heading"
              className="mt-2 text-2xl font-bold leading-tight"
            >
              {state.resumable.name}
            </h2>
            {state.resumable.programName && (
              <p className="text-sm opacity-80">
                {state.resumable.programName}
              </p>
            )}
            <button
              type="button"
              onClick={() => void resume()}
              disabled={busy}
              className="mt-4 w-full py-3 rounded-xl font-bold text-base flex items-center justify-center gap-2"
              style={{ background: 'oklch(0.18 0.04 50)', color: 'oklch(0.95 0.05 65)' }}
            >
              <Play size={18} fill="currentColor" /> Resume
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

        {error && <div className="mt-3"><ErrorAlert message={error} /></div>}

        <div className="mt-2.5">
          {state.sessions.length > 1 && (
            <details className="group">
              <summary className="flex min-h-12 items-center gap-3 px-1.5 font-medium cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                <ChevronDown
                  size={18}
                  aria-hidden
                  className="text-[var(--color-fg-dim)] group-open:rotate-180"
                />
                Or pick a session
              </summary>
              <ul className="space-y-1.5 mb-2">
                {state.sessions.map((session) => (
                  <li key={session.id}>
                    <button
                      type="button"
                      onClick={() => navigate(`/preview/${session.id}`)}
                      disabled={busy}
                      className="card-tight w-full flex items-center justify-between gap-2 px-4 py-3 text-left hover:bg-[var(--color-surface-2)]"
                    >
                      <span className="font-medium [overflow-wrap:anywhere]">{session.name}</span>
                      <ArrowRight size={16} aria-hidden className="shrink-0 text-[var(--color-fg-dim)]" />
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
              className="flex w-full min-h-12 items-center gap-3 rounded-xl px-1.5 text-left font-medium hover:bg-[var(--color-surface-2)]"
            >
              <Plus size={18} aria-hidden className="text-[var(--color-fg-dim)]" />
              Start empty workout
            </button>
          )}
          <RecommendationBanner />
          <button
            type="button"
            onClick={() => navigate('/coach')}
            className="flex w-full min-h-12 items-center gap-3 rounded-xl px-1.5 text-left font-medium hover:bg-[var(--color-surface-2)]"
          >
            <MessageCircle size={18} aria-hidden className="text-[var(--color-fg-dim)]" />
            Ask Coach
          </button>
          <QuickAiNoteCard />
        </div>
      </div>
    </>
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
      className="rounded-[18px] bg-[var(--color-surface)] border border-[var(--color-border)] px-4 pt-[19px] pb-4"
      aria-labelledby="today-primary-heading"
    >
      <p className="text-[11px] font-bold uppercase tracking-[1.45px] text-[var(--color-accent)]">
        Next up
      </p>
      <h2
        id="today-primary-heading"
        className="mt-1 text-[32px] font-bold leading-tight tracking-[-1.25px] [overflow-wrap:anywhere]"
      >
        {template.name}
      </h2>
      <p className="nums mt-px text-[13px] text-[var(--color-fg-dim)] [overflow-wrap:anywhere]">
        {program.name} · {rows.length} {rows.length === 1 ? 'exercise' : 'exercises'} ·{' '}
        {sets} {sets === 1 ? 'set' : 'sets'}
      </p>

      <div className="mt-4 mb-3.5">
        {rows.length === 0 ? (
          <p className="text-sm text-[var(--color-fg-dim)]">
            No exercises planned yet. You can add them during the workout.
          </p>
        ) : (
          <ol id="today-exercises" className="nums" aria-label="Planned exercises">
            {visibleRows.map((row, index) => (
              <li
                key={row.id}
                className="flex min-h-[43px] items-center gap-1.5 py-2 border-t border-[var(--color-border)]"
              >
                <span aria-hidden className="min-w-5 text-xs text-[var(--color-fg-dim)]">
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
            <ChevronDown size={16} aria-hidden className={expanded ? 'rotate-180' : ''} />
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={onStart}
        disabled={busy}
        className="btn-primary w-full text-base"
      >
        <Play size={18} aria-hidden /> {busy ? 'Starting…' : 'Start workout'}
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
    <section className="card p-5" aria-labelledby="today-primary-heading">
      <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-[var(--color-accent)]">
        Get started
      </div>
      <h2
        id="today-primary-heading"
        className="mt-3 text-2xl font-bold leading-tight"
      >
        {hasEmptyProgram ? 'Add a session to your program' : 'Create a program'}
      </h2>
      <p className="mt-1.5 text-sm text-[var(--color-fg-dim)]">
        {hasEmptyProgram
          ? 'Your active program has no sessions yet. Add one to get a suggested workout here.'
          : 'Build a reusable training template, or start logging right away and organise it later.'}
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
