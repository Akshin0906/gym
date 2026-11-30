import { getISOWeek, getISOWeekYear } from 'date-fns'
import type {
  Exercise,
  LoadConvention,
  LoggedSet,
  MuscleGroup,
  PostWorkoutFeedbackV2,
  SessionExerciseSnapshot,
  SessionTemplate,
  UnfinishedWorkNoteV1,
  WorkoutSession,
} from '../db/types'
import { buildWeeklySetCountsSplit, summarizeTonnage, type TonnageSummary } from './analytics'
import {
  loadConventionsComparableForProgression,
  loadSemantics,
  resolveSetDumbbellCount,
  resolveSetLoadConvention,
  setKindOf,
} from './measurement'
import { MUSCLE_ORDER } from './muscles'
import { buildSessionAttainment } from './plannedVsPerformed'

// Everything the post-workout summary shows, derived from local data only.
// Pure: the Dexie loader in db/repositories/workoutSummary.ts gathers the
// inputs, and nothing here reads storage or the clock.

export interface TopSet {
  weightLbs: number
  reps: number
  convention: LoadConvention
}

export type TrendDirection = 'up' | 'down' | 'same'

// What the "Last" column can honestly say.
//   compared        same convention as today, so a direction is meaningful
//   first_time      no earlier completed session has a working set of it
//   different_unit  the most recent earlier session measured it another way
//   not_comparable  today's own working sets disagree about units
export type LastTopSet =
  | { kind: 'compared'; top: TopSet; trend: TrendDirection }
  | { kind: 'first_time' }
  | { kind: 'different_unit' }
  | { kind: 'not_comparable' }

export interface ExerciseTopSetRow {
  exerciseId: string
  exerciseName: string
  workingSets: number
  // Null when the exercise had no planned sets (freestyle or added mid-session).
  plannedSets: number | null
  // The single convention today's working sets share, or null when mixed.
  convention: LoadConvention | null
  // Null when today's working sets do not share one convention.
  today: TopSet | null
  last: LastTopSet
}

export type BestKind = 'heaviest' | 'most_reps_at_weight'

export interface ExerciseBest {
  exerciseId: string
  exerciseName: string
  kind: BestKind
  // Today's set that earned it.
  set: TopSet
  // Heaviest: the earlier hardest weight. Most reps: the earlier max reps at
  // exactly `set.weightLbs`.
  previous: number
}

export interface SessionComparison {
  sessionId: string
  sessionName: string
  completedAt: number
  // today − previous, in whole minutes.
  durationDeltaMinutes: number
  workingSetDelta: number
  // Null when the workouts have no comparable volume in pounds.
  volumeDelta: number | null
}

export interface WeeklyMuscleRow {
  muscle: MuscleGroup
  today: number
  week: number
}

export interface WorkoutFacts {
  startedAt: number
  completedAt: number
  durationMinutes: number
  workingSets: number
  plannedSets: number | null
  // Exercises with at least one working set today.
  exerciseCount: number
  volume: TonnageSummary
}

export interface WorkoutSummary {
  sessionId: string
  sessionName: string
  programName: string | null
  facts: WorkoutFacts
  comparison: SessionComparison | null
  bests: ExerciseBest[]
  exercises: ExerciseTopSetRow[]
  firstTimeCount: number
  unfinishedSetTotal: number
  unfinishedWork: UnfinishedWorkNoteV1 | null
  weekly: WeeklyMuscleRow[]
  feedback: PostWorkoutFeedbackV2 | null
  nextUp: { templateId: string; name: string } | null
}

export interface WorkoutSummaryInput {
  // The session just completed. `completedAt` must be set.
  session: WorkoutSession
  // Every set logged in this session (warm-ups included; they are filtered here).
  sets: LoggedSet[]
  exercises: Map<string, Exercise>
  // Other sessions the loader read. Only strictly earlier completions count.
  otherSessions: WorkoutSession[]
  // Sets belonging to `otherSessions`, as read. Duplicates are tolerated.
  otherSets: LoggedSet[]
  // The active program and its templates, or null when there is none.
  activeProgram: { id: string; templates: SessionTemplate[] } | null
}

export function durationMinutes(startedAt: number, completedAt: number): number {
  return Math.max(1, Math.round((completedAt - startedAt) / 60_000))
}

export function priorSessionsNewestFirst(
  candidates: WorkoutSession[],
  sessionId: string,
  completedAt: number,
) {
  return candidates
    .filter(
      (other): other is WorkoutSession & { completedAt: number } =>
        other.id !== sessionId &&
        other.completedAt !== null &&
        other.completedAt < completedAt,
    )
    .sort((a, b) => {
      if (a.completedAt !== b.completedAt) return b.completedAt - a.completedAt
      // Imported sessions can share a timestamp. Use the same tie-break when
      // loading the previous session's sets and choosing its comparison.
      if (a.id === b.id) return 0
      return a.id < b.id ? -1 : 1
    })
}

function snapshotRow(
  session: WorkoutSession,
  exerciseId: string,
): SessionExerciseSnapshot | undefined {
  return session.exerciseSnapshot.find((row) => row.exerciseId === exerciseId)
}

function isWorking(set: LoggedSet): boolean {
  return setKindOf(set) === 'working'
}

// Strict: every set must carry the same frozen convention. `unknown` and
// `total` are NOT merged here, because the summary only ever makes up/down
// claims, and those need loadConventionsComparableForProgression.
function sharedConvention(
  sets: readonly LoggedSet[],
  snapshot: SessionExerciseSnapshot | undefined,
): LoadConvention | null {
  let shared: LoadConvention | null = null
  for (const set of sets) {
    const convention = resolveSetLoadConvention(set, snapshot)
    if (shared === null) shared = convention
    else if (!loadConventionsComparableForProgression(shared, convention)) {
      return null
    }
  }
  return shared
}

// Positive when `a` is a harder load than `b` under `convention`.
function compareWeight(
  a: number,
  b: number,
  convention: LoadConvention,
): number {
  const diff = a - b
  if (diff === 0) return 0
  return loadSemantics(convention).higherIsHarder ? Math.sign(diff) : -Math.sign(diff)
}

function topSetOf(
  sets: readonly LoggedSet[],
  convention: LoadConvention,
): TopSet | null {
  let top: TopSet | null = null
  for (const set of sets) {
    if (
      top === null ||
      compareWeight(set.weightLbs, top.weightLbs, convention) > 0 ||
      (set.weightLbs === top.weightLbs && set.reps > top.reps)
    ) {
      top = { weightLbs: set.weightLbs, reps: set.reps, convention }
    }
  }
  return top
}

export function trendBetween(today: TopSet, last: TopSet): TrendDirection {
  const weight = compareWeight(today.weightLbs, last.weightLbs, today.convention)
  if (weight > 0) return 'up'
  if (weight < 0) return 'down'
  if (today.reps > last.reps) return 'up'
  if (today.reps < last.reps) return 'down'
  return 'same'
}

function weekKey(epochMs: number): string {
  return `${getISOWeekYear(epochMs)}-W${String(getISOWeek(epochMs)).padStart(2, '0')}`
}

// How an exercise's sets entered a workout's volume. A per-dumbbell set is
// keyed by whether its dumbbell count was recorded, because only a counted one
// is in the total: two workouts compare only when each lift contributed (or
// was left out) the same way in both.
type VolumeUnit = LoadConvention | 'per_dumbbell_uncounted' | 'mixed'

function volumeConventions(session: WorkoutSession, sets: LoggedSet[]) {
  const conventions = new Map<string, VolumeUnit>()
  for (const set of sets) {
    const row = snapshotRow(session, set.exerciseId)
    const convention = resolveSetLoadConvention(set, row)
    const unit: VolumeUnit =
      convention === 'per_dumbbell' &&
      resolveSetDumbbellCount(set, row) === undefined
        ? 'per_dumbbell_uncounted'
        : convention
    const previous = conventions.get(set.exerciseId)
    const consistent = previous === undefined || previous === unit
    conventions.set(set.exerciseId, consistent ? unit : 'mixed')
  }
  return conventions
}

function comparableVolumeDelta(
  current: WorkoutSession,
  sets: LoggedSet[],
  volume: TonnageSummary,
  previous: WorkoutSession,
  previousSets: LoggedSet[],
): number | null {
  const previousVolume = summarizeTonnage(previousSets, previous.exerciseSnapshot)
  if (!volume.countedSets || !previousVolume.countedSets) return null

  const currentUnits = volumeConventions(current, sets)
  const previousUnits = volumeConventions(previous, previousSets)
  for (const id of new Set([...currentUnits.keys(), ...previousUnits.keys()])) {
    // Adding or dropping a lift recorded in total pounds legitimately changes
    // the total. Other units need consistent coverage across both workouts.
    const today = currentUnits.get(id) ?? 'total'
    const last = previousUnits.get(id) ?? 'total'
    if (
      today === 'mixed' || last === 'mixed' ||
      (today === 'per_dumbbell_uncounted') !== (last === 'per_dumbbell_uncounted') ||
      (today !== 'per_dumbbell_uncounted' &&
        last !== 'per_dumbbell_uncounted' &&
        !loadConventionsComparableForProgression(today, last))
    ) {
      return null
    }
  }
  return volume.tonnage - previousVolume.tonnage
}

export function buildWorkoutSummary(input: WorkoutSummaryInput): WorkoutSummary {
  const { session, exercises } = input
  if (session.completedAt === null) {
    throw new Error('A workout summary needs a completed session')
  }
  const completedAt = session.completedAt
  const currentSets = input.sets.filter((s) => s.workoutSessionId === session.id)

  const prior = priorSessionsNewestFirst(input.otherSessions, session.id, completedAt)
  const history = new Map(prior.map((other) => [other.id, other]))
  const historySetsById = new Map<string, LoggedSet>()
  for (const set of input.otherSets) {
    if (history.has(set.workoutSessionId)) historySetsById.set(set.id, set)
  }
  const historySets = Array.from(historySetsById.values())

  // ---- Facts (phase 1 and phase 2) ----
  const attainment = buildSessionAttainment(session, currentSets, exercises)
  const facts: WorkoutFacts = {
    startedAt: session.startedAt,
    completedAt,
    durationMinutes: durationMinutes(session.startedAt, completedAt),
    workingSets: attainment.workingSetTotal,
    plannedSets: attainment.plannedSetTotal,
    exerciseCount: attainment.exercises.filter((row) => row.workingSets > 0)
      .length,
    volume: summarizeTonnage(currentSets, session.exerciseSnapshot),
  }

  // ---- Same-template comparison ----
  let comparison: SessionComparison | null = null
  if (session.sessionTemplateId !== null) {
    const previous = prior.find((s) => s.sessionTemplateId === session.sessionTemplateId)
    if (previous) {
      const prevSets = historySets.filter(
        (s) => s.workoutSessionId === previous.id,
      )
      const prevWorking = prevSets.filter(isWorking).length
      comparison = {
        sessionId: previous.id,
        sessionName: previous.name,
        completedAt: previous.completedAt,
        durationDeltaMinutes:
          facts.durationMinutes -
          durationMinutes(previous.startedAt, previous.completedAt),
        workingSetDelta: facts.workingSets - prevWorking,
        volumeDelta: comparableVolumeDelta(session, currentSets, facts.volume, previous, prevSets),
      }
    }
  }

  // ---- Per-exercise top sets and bests ----
  const rows: ExerciseTopSetRow[] = []
  const bests: ExerciseBest[] = []
  for (const row of attainment.exercises) {
    if (row.workingSets === 0) continue
    const snapshot = snapshotRow(session, row.exerciseId)
    const todayWorking = currentSets.filter(
      (s) => s.exerciseId === row.exerciseId && isWorking(s),
    )
    const convention = sharedConvention(todayWorking, snapshot)
    const today = convention === null ? null : topSetOf(todayWorking, convention)

    // Earlier working sets of this exercise, grouped by session.
    const earlierBySession = new Map<string, LoggedSet[]>()
    for (const set of historySets) {
      if (set.exerciseId !== row.exerciseId || !isWorking(set)) continue
      const list = earlierBySession.get(set.workoutSessionId) ?? []
      list.push(set)
      earlierBySession.set(set.workoutSessionId, list)
    }

    let last: LastTopSet
    if (earlierBySession.size === 0) {
      last = { kind: 'first_time' }
    } else if (convention === null || today === null) {
      last = { kind: 'not_comparable' }
    } else {
      const lastSession = prior.find((s) => earlierBySession.has(s.id))
      const lastSets = lastSession ? earlierBySession.get(lastSession.id) ?? [] : []
      const lastConvention = lastSession
        ? sharedConvention(lastSets, snapshotRow(lastSession, row.exerciseId))
        : null
      const lastTop =
        lastConvention !== null &&
        loadConventionsComparableForProgression(lastConvention, convention)
          ? topSetOf(lastSets, lastConvention)
          : null
      last =
        lastTop === null
          ? { kind: 'different_unit' }
          : { kind: 'compared', top: lastTop, trend: trendBetween(today, lastTop) }
    }

    rows.push({
      exerciseId: row.exerciseId,
      exerciseName: row.exerciseName,
      workingSets: row.workingSets,
      plannedSets: row.plannedSets,
      convention,
      today,
      last,
    })

    if (convention === null || today === null) continue
    // Every earlier working set measured exactly the same way, each read with
    // its own frozen convention.
    const comparable: LoggedSet[] = []
    for (const [sessionId, list] of earlierBySession) {
      const earlierSession = history.get(sessionId)
      const snap = earlierSession
        ? snapshotRow(earlierSession, row.exerciseId)
        : undefined
      for (const set of list) {
        if (
          loadConventionsComparableForProgression(
            resolveSetLoadConvention(set, snap),
            convention,
          )
        ) {
          comparable.push(set)
        }
      }
    }
    if (comparable.length === 0) continue
    const best = bestFor(row.exerciseId, row.exerciseName, today, todayWorking, comparable, convention)
    if (best) bests.push(best)
  }

  // ---- This week so far ----
  const weekOf = weekKey(completedAt)
  const todayCounts =
    buildWeeklySetCountsSplit(currentSets, exercises).find(
      (r) => r.weekKey === weekOf,
    )?.direct ?? {}
  const weekSets = [
    ...currentSets,
    ...historySets.filter((s) => s.workoutSessionId !== session.id),
  ]
  const weekCounts =
    buildWeeklySetCountsSplit(weekSets, exercises).find(
      (r) => r.weekKey === weekOf,
    )?.direct ?? {}
  const weekly: WeeklyMuscleRow[] = MUSCLE_ORDER.filter(
    (m) => (todayCounts[m] ?? 0) > 0,
  ).map((muscle) => ({
    muscle,
    today: todayCounts[muscle] ?? 0,
    week: weekCounts[muscle] ?? 0,
  }))

  // ---- Next up: same rule as TodayScreen ----
  let nextUp: WorkoutSummary['nextUp'] = null
  if (
    input.activeProgram !== null &&
    session.programId === input.activeProgram.id
  ) {
    const templates = input.activeProgram.templates
      .slice()
      .sort((a, b) => a.order - b.order)
    if (templates.length > 0) {
      const idx = templates.findIndex((t) => t.id === session.sessionTemplateId)
      const next = templates[idx === -1 ? 0 : (idx + 1) % templates.length]
      nextUp = { templateId: next.id, name: next.name }
    }
  }

  return {
    sessionId: session.id,
    sessionName: session.name,
    programName: session.programName,
    facts,
    comparison,
    bests,
    exercises: rows,
    firstTimeCount: rows.filter((r) => r.last.kind === 'first_time').length,
    unfinishedSetTotal: attainment.unfinishedSetTotal ?? 0,
    unfinishedWork: session.unfinishedWork ?? null,
    weekly,
    feedback: session.postWorkoutFeedback ?? null,
    nextUp,
  }
}

function bestFor(
  exerciseId: string,
  exerciseName: string,
  today: TopSet,
  todayWorking: LoggedSet[],
  earlier: LoggedSet[],
  convention: LoadConvention,
): ExerciseBest | null {
  let hardestEarlier = earlier[0].weightLbs
  for (const set of earlier) {
    if (compareWeight(set.weightLbs, hardestEarlier, convention) > 0) {
      hardestEarlier = set.weightLbs
    }
  }
  if (compareWeight(today.weightLbs, hardestEarlier, convention) > 0) {
    return {
      exerciseId,
      exerciseName,
      kind: 'heaviest',
      set: today,
      previous: hardestEarlier,
    }
  }

  const earlierMaxReps = new Map<number, number>()
  for (const set of earlier) {
    earlierMaxReps.set(
      set.weightLbs,
      Math.max(earlierMaxReps.get(set.weightLbs) ?? 0, set.reps),
    )
  }
  const todayMaxReps = new Map<number, number>()
  for (const set of todayWorking) {
    todayMaxReps.set(
      set.weightLbs,
      Math.max(todayMaxReps.get(set.weightLbs) ?? 0, set.reps),
    )
  }
  let pick: { weight: number; reps: number; was: number } | null = null
  for (const [weight, reps] of todayMaxReps) {
    const was = earlierMaxReps.get(weight)
    if (was === undefined || reps <= was) continue
    if (pick === null || compareWeight(weight, pick.weight, convention) > 0) {
      pick = { weight, reps, was }
    }
  }
  if (pick === null) return null
  return {
    exerciseId,
    exerciseName,
    kind: 'most_reps_at_weight',
    set: { weightLbs: pick.weight, reps: pick.reps, convention },
    previous: pick.was,
  }
}

// ---- Wording helpers shared by the component and its tests ----

export function formatLoad(weightLbs: number, convention: LoadConvention): string {
  if (convention === 'bodyweight' && weightLbs === 0) return 'bodyweight'
  if (convention === 'machine_setting') return `setting ${weightLbs}`
  if (convention === 'bodyweight') return `${weightLbs} lb added`
  if (convention === 'assistance') return `${weightLbs} lb assist`
  if (convention === 'per_dumbbell') return `${weightLbs} lb/dumbbell`
  return `${weightLbs} lb`
}

export function formatTopSet(top: TopSet): string {
  const weight =
    top.convention === 'bodyweight' && top.weightLbs === 0
      ? 'BW'
      : String(top.weightLbs)
  return `${weight} × ${top.reps}`
}

export function bestTitle(best: ExerciseBest): string {
  if (best.kind === 'heaviest') {
    return best.set.convention === 'assistance'
      ? 'Least assistance so far'
      : 'Heaviest set so far'
  }
  return `Most reps at ${formatLoad(best.set.weightLbs, best.set.convention)}`
}

export function bestPrevious(best: ExerciseBest): string {
  if (best.kind === 'heaviest') {
    return `was ${formatLoad(best.previous, best.set.convention)}`
  }
  return `was ${best.previous} ${best.previous === 1 ? 'rep' : 'reps'}`
}

const MINUS = '−'

export function durationDeltaText(delta: number): string {
  if (delta === 0) return 'Same length'
  return `${Math.abs(delta)} min ${delta < 0 ? 'shorter' : 'longer'}`
}

export function setDeltaText(delta: number): string {
  if (delta === 0) return 'Same as last'
  return delta > 0 ? `+${delta}` : `${MINUS}${Math.abs(delta)}`
}

// Floating-point tonnage (22.5 lb x 9) can leave a residue that would read as
// "+0"; anything under half a pound-rep is treated as unchanged.
export function volumeDeltaText(delta: number): string {
  if (Math.abs(delta) < 0.5) return 'Same'
  const magnitude = Math.abs(delta).toLocaleString()
  return delta > 0 ? `+${magnitude}` : `${MINUS}${magnitude}`
}

export function isPositiveVolumeDelta(delta: number | null): boolean {
  return delta !== null && delta >= 0.5
}
