import { format } from 'date-fns'
import { WEEKDAYS, type trainingProgress } from './trainingProgress'
import type { LoggedSet, SessionExerciseSnapshot, WorkoutSession } from '../db/types'
import { repAttainment, resolveRepTarget, setKindOf } from './measurement'

// Include planned movements with zero logs and added movements with no plan.
// Never look up a present-day template or measurement to reconstruct a past day.
export function workoutPerformance(session: WorkoutSession, sets: LoggedSet[]) {
  const grouped = new Map<string, LoggedSet[]>()
  const plans = new Map<string, SessionExerciseSnapshot>()
  for (const row of session.exerciseSnapshot) {
    plans.set(row.exerciseId, row)
    grouped.set(row.exerciseId, [])
  }
  for (const set of sets) {
    const rows = grouped.get(set.exerciseId) ?? []
    rows.push(set)
    grouped.set(set.exerciseId, rows)
  }
  return Array.from(grouped, ([exerciseId, logged]) => {
    const plan = plans.get(exerciseId)
    const working = logged.filter(set => setKindOf(set) === 'working')
    const { bounds } = resolveRepTarget(plan)
    return {
      exerciseId,
      plan: plan ? {
        targetSets: plan.targetSets,
        repRange: plan.targetRepRange,
        repBounds: bounds,
        loadConvention: plan.loadConvention ?? 'unknown',
        dumbbellCount: plan.dumbbellCount,
        warmupSets: plan.warmupSets,
      } : null,
      loggedNonWarmupSets: working.length,
      setsInRepRange: bounds
        ? working.filter(s => repAttainment(s.reps, bounds) === 'in_range').length
        : null,
      sets: logged.sort((a, b) => a.setNumber - b.setNumber || a.loggedAt - b.loggedAt),
    }
  })
}

function earlierVisit(session: WorkoutSession, row: ReturnType<typeof workoutPerformance>[number]) {
  return {
    sessionId: session.id,
    startedAt: session.startedAt,
    plan: row.plan,
    loggedNonWarmupSets: row.loggedNonWarmupSets,
    setsInRepRange: row.setsInRepRange,
    sets: row.sets.map(s => [
      s.weightLbs, s.reps, s.rpe, s.loadConvention ?? 'unknown', s.dumbbellCount ?? null,
      s.setKind ?? 'unclassified',
    ]),
  }
}

const MAX_OLDER_VISITS_PER_LIFT = 24

interface HistoryGroup {
  exerciseId: string
  olderVisits: ReturnType<typeof earlierVisit>[]
}

// Include the newest older visit for each lift before adding another round.
// Stop at whole visits and expose omitted coverage to the model.
export function exerciseHistory(
  older: WorkoutSession[], setsBySession: Map<string, LoggedSet[]>, budget: number,
) {
  const index = new Map<string, HistoryGroup>()
  let totalVisits = 0
  for (const session of older) {
    for (const row of workoutPerformance(session, setsBySession.get(session.id) ?? [])) {
      totalVisits++
      const group = index.get(row.exerciseId) ?? { exerciseId: row.exerciseId, olderVisits: [] }
      if (group.olderVisits.length < MAX_OLDER_VISITS_PER_LIFT) group.olderVisits.push(earlierVisit(session, row))
      index.set(row.exerciseId, group)
    }
  }
  const selected = new Map<string, HistoryGroup>()
  const encoder = new TextEncoder()
  const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).length + 1
  let included = 0
  for (let depth = 0; depth < MAX_OLDER_VISITS_PER_LIFT && budget > 0; depth++) {
    let added = false
    for (const { exerciseId, olderVisits } of index.values()) {
      const visit = olderVisits[depth]
      if (!visit) continue
      const group = selected.get(exerciseId)
      const cost = bytes(visit) + (group ? 0 : bytes({ exerciseId, olderVisits: [] }))
      if (cost > budget) continue
      if (group) group.olderVisits.push(visit)
      else selected.set(exerciseId, { exerciseId, olderVisits: [visit] })
      budget -= cost
      added = true
      included++
    }
    if (!added) break
  }
  return {
    olderWorkoutCount: older.length,
    omittedExerciseVisits: totalVisits - included,
    setColumns: ['weightLbs', 'reps', 'rpe', 'loadConvention', 'dumbbellCount', 'setKind'],
    groups: [...selected.values()],
  }
}

function averageScore(scores: (number | null | undefined)[]) {
  const recorded = scores.filter(score => score != null)
  return {
    samples: recorded.length,
    mean: recorded.length
      ? Number((recorded.reduce((sum, score) => sum + score, 0) / recorded.length).toFixed(1))
      : null,
  }
}

// Reuse Today’s local calendar and qualifying sets, including the partial week.
// No generated text, stored rollups or extra writes to invalidate on log edits.
export function trainingSummary(
  days: ReturnType<typeof trainingProgress>['days'],
  sessions: Pick<WorkoutSession, 'id' | 'preWorkoutCheckIn' | 'postWorkoutFeedback'>[],
) {
  const byId = new Map(sessions.map(session => [session.id, session]))
  const weeks = []
  for (let i = 0; i < days.length; i += WEEKDAYS.length) {
    const week = days.slice(i, i + WEEKDAYS.length)
    const workouts = week.flatMap(day => day.workouts.map(workout => byId.get(workout.id)))
    weeks.push({
      weekStarting: format(week[0].date, 'yyyy-MM-dd'),
      workouts: workouts.length,
      nonWarmupSets: week.reduce((sum, day) => sum + day.sets, 0),
      recovery: averageScore(workouts.map(w => w?.preWorkoutCheckIn?.perceivedRecovery)),
      sessionRpe: averageScore(workouts.map(w => w?.postWorkoutFeedback?.sessionRpe)),
    })
  }
  return weeks
}
