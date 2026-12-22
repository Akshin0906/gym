import Dexie from 'dexie'
import { db } from '../schema'
import { estimated1RMForLoad } from '../../lib/analytics'
import {
  exerciseFrozenLoadFields,
  isDumbbellCount,
  isLoadConvention,
  isSetKind,
  resolveSetDumbbellCount,
  resolveSetLoadConvention,
  resolveSnapshotDumbbellCount,
  setKindOf,
} from '../../lib/measurement'
import { assertPostWorkoutFeedback } from '../../lib/postWorkoutFeedback'
import { assertUnfinishedWorkNote } from '../../lib/unfinishedWork'
import { mutateLocalData } from './syncState'
import {
  assertPreWorkoutCheckIn,
  isPerceivedRecoveryScore,
} from '../../lib/preWorkoutCheckIn'
import type {
  DumbbellCount,
  LoadConvention,
  LoggedSet,
  PerceivedRecoveryScore,
  PostWorkoutFeedbackV2,
  PreWorkoutCheckInV1,
  Program,
  SessionExerciseSnapshot,
  SessionTemplate,
  SetKind,
  UnfinishedWorkNoteV1,
  UnfinishedWorkReason,
  WorkoutSession,
} from '../types'

export async function startSession(
  template: SessionTemplate | null,
  program: Program | null,
  options: { resolveExisting?: boolean } = {},
): Promise<string> {
  const newId = crypto.randomUUID()
  const now = Date.now()

  await mutateLocalData(
    [
      db.workoutSessions,
      db.loggedSets,
      db.templateExercises,
      db.sessionTemplates,
      db.programs,
      db.exercises,
    ],
    async () => {
      let authoritativeTemplate = template
      let authoritativeProgramName = program?.name ?? null
      // A stale preview must not start a template that has since been archived,
      // deactivated, deleted, or moved to another program.
      if ((template === null) !== (program === null)) {
        throw new SessionTemplateUnavailableError()
      }
      if (template && program) {
        const [currentTemplate, currentProgram] = await Promise.all([
          db.sessionTemplates.get(template.id),
          db.programs.get(program.id),
        ])
        if (
          !currentTemplate ||
          currentTemplate.programId !== program.id ||
          !currentProgram ||
          currentProgram.isActive !== 1 ||
          currentProgram.archivedAt !== null
        ) {
          throw new SessionTemplateUnavailableError()
        }
        authoritativeTemplate = currentTemplate
        authoritativeProgramName = currentProgram.name
      }

      // Never end or discard an existing workout as an implicit side effect of
      // starting another one. Callers must first show an explicit confirmation,
      // then retry with resolveExisting=true.
      const stale = await db.workoutSessions
        .filter((s) => s.completedAt === null)
        .toArray()
      if (stale.length > 0 && !options.resolveExisting) {
        throw new UnfinishedWorkoutError()
      }
      for (const s of stale) {
        const lastSet = await db.loggedSets
          .where('workoutSessionId')
          .equals(s.id)
          .reverse()
          .sortBy('loggedAt')
          .then((arr) => arr[0])
        if (!lastSet) {
          await db.workoutSessions.delete(s.id)
          continue
        }
        await db.workoutSessions.update(s.id, {
          completedAt: Math.max(
            lastSet.loggedAt,
            s.startedAt,
            s.preWorkoutCheckIn?.recordedAt ?? 0,
          ),
        })
      }

      // Invariant 11: snapshot the template's exercises.
      const snapshot: SessionExerciseSnapshot[] = authoritativeTemplate
        ? (
            await db.templateExercises
              .where('[sessionTemplateId+order]')
              .between(
                [authoritativeTemplate.id, Dexie.minKey],
                [authoritativeTemplate.id, Dexie.maxKey],
              )
              .toArray()
          ).map((te) => ({
            exerciseId: te.exerciseId,
            order: te.order,
            targetSets: te.targetSets,
            targetRepRange: te.targetRepRange,
            ...(te.repBounds !== undefined ? { repBounds: te.repBounds } : {}),
            ...(te.warmupSets !== undefined
              ? { warmupSets: te.warmupSets }
              : {}),
          }))
        : []

      // Freeze the load convention for each planned exercise, including an
      // explicit `unknown`. Writing it even when nothing is configured is the
      // point: an absent field is indistinguishable from a legacy row, and a
      // later edit to the exercise must never change how this session reads.
      // The dumbbell count is frozen with it, by the same rule.
      for (const row of snapshot) {
        Object.assign(
          row,
          exerciseFrozenLoadFields(await db.exercises.get(row.exerciseId)),
        )
      }

      await db.workoutSessions.add({
        id: newId,
        sessionTemplateId: authoritativeTemplate?.id ?? null,
        programId: program?.id ?? null,
        name: authoritativeTemplate?.name ?? 'Freestyle',
        programName: authoritativeProgramName,
        exerciseSnapshot: snapshot,
        startedAt: now,
        completedAt: null,
        preWorkoutCheckIn: null,
      })
    },
  )

  return newId
}

export class UnfinishedWorkoutError extends Error {
  constructor() {
    super('An unfinished workout already exists')
    this.name = 'UnfinishedWorkoutError'
  }
}

export class SessionTemplateUnavailableError extends Error {
  constructor() {
    super('This workout is no longer available from the active program')
    this.name = 'SessionTemplateUnavailableError'
  }
}

export function isResumable(
  startedAt: number,
  now: number = Date.now(),
): boolean {
  const started = new Date(startedAt)
  const current = new Date(now)
  return (
    startedAt <= now &&
    started.getFullYear() === current.getFullYear() &&
    started.getMonth() === current.getMonth() &&
    started.getDate() === current.getDate()
  )
}

export async function getResumableSession(): Promise<WorkoutSession | undefined> {
  const inProgress = await db.workoutSessions
    .filter((s) => s.completedAt === null)
    .toArray()
  if (inProgress.length === 0) return undefined
  const candidate = inProgress.sort((a, b) => b.startedAt - a.startedAt)[0]
  return isResumable(candidate.startedAt) ? candidate : undefined
}

export async function getSession(id: string): Promise<WorkoutSession | undefined> {
  return db.workoutSessions.get(id)
}

export async function endSession(id: string): Promise<void> {
  await mutateLocalData(
    [db.workoutSessions, db.loggedSets],
    async () => {
      const session = await db.workoutSessions.get(id)
      if (!session) throw new Error('Session not found')
      if (session.completedAt !== null) return false
      if (session.preWorkoutCheckIn === null) {
        const setCount = await db.loggedSets
          .where('workoutSessionId')
          .equals(id)
          .count()
        if (setCount === 0) {
          throw new Error('Complete or skip the pre-workout check-in first')
        }
      }
      await db.workoutSessions.update(id, {
        completedAt: Math.max(
          Date.now(),
          session.startedAt,
          session.preWorkoutCheckIn?.recordedAt ?? 0,
        ),
      })
      return true
    },
    (changed) => changed,
  )
}

export async function recordPreWorkoutCheckIn(
  id: string,
  perceivedRecovery: PerceivedRecoveryScore | null,
): Promise<PreWorkoutCheckInV1> {
  if (
    perceivedRecovery !== null &&
    !isPerceivedRecoveryScore(perceivedRecovery)
  ) {
    throw new Error('Invalid perceived recovery score')
  }

  return mutateLocalData(
    [db.workoutSessions, db.loggedSets],
    async () => {
      const session = await db.workoutSessions.get(id)
      if (!session) throw new Error('Session not found')
      if (session.completedAt !== null) {
        throw new Error('Pre-workout check-in requires an active session')
      }
      if (
        session.preWorkoutCheckIn !== undefined &&
        session.preWorkoutCheckIn !== null
      ) {
        assertPreWorkoutCheckIn(session.preWorkoutCheckIn)
        return session.preWorkoutCheckIn
      }
      if (session.preWorkoutCheckIn === undefined) {
        throw new Error('Pre-workout check-in is unavailable for this session')
      }
      const setCount = await db.loggedSets
        .where('workoutSessionId')
        .equals(id)
        .count()
      if (setCount > 0) {
        throw new Error('Pre-workout check-in must precede logged work sets')
      }

      const checkIn: PreWorkoutCheckInV1 = {
        version: 1,
        perceivedRecovery,
        recordedAt: Math.max(Date.now(), session.startedAt),
      }
      assertPreWorkoutCheckIn(checkIn)
      await db.workoutSessions.update(id, { preWorkoutCheckIn: checkIn })
      return checkIn
    },
  )
}

export async function updatePostWorkoutFeedback(
  id: string,
  feedback: PostWorkoutFeedbackV2,
): Promise<void> {
  assertPostWorkoutFeedback(feedback)
  await mutateLocalData([db.workoutSessions], async () => {
    const session = await db.workoutSessions.get(id)
    if (!session) throw new Error('Session not found')
    if (session.completedAt === null) {
      throw new Error('Post-workout feedback requires a completed session')
    }
    await db.workoutSessions.update(id, { postWorkoutFeedback: feedback })
  })
}

// Collapse markers are derived UI state that also happens to live in the
// exported payload. They deliberately do NOT advance the local revision: they
// change many times per workout, and any real mutation (a set, the completion)
// carries them to the mirror on the next sync.
export async function setSessionDoneExercises(
  id: string,
  doneExerciseIds: string[],
): Promise<void> {
  await db.workoutSessions.update(id, { doneExerciseIds })
}

// Optional context for planned work that was not completed. Separate from
// postWorkoutFeedback so existing feedback semantics are untouched, and
// clearable, because a guess recorded in haste should be removable.
export async function setUnfinishedWorkReason(
  id: string,
  reason: UnfinishedWorkReason | null,
): Promise<UnfinishedWorkNoteV1 | null> {
  return mutateLocalData([db.workoutSessions], async () => {
    const session = await db.workoutSessions.get(id)
    if (!session) throw new Error('Session not found')
    if (session.completedAt === null) {
      throw new Error('Unfinished-work context requires a completed session')
    }
    if (reason === null) {
      await db.workoutSessions.update(id, { unfinishedWork: null })
      return null
    }
    const note: UnfinishedWorkNoteV1 = {
      version: 1,
      reason,
      recordedAt: Math.max(Date.now(), session.completedAt),
    }
    assertUnfinishedWorkNote(note)
    await db.workoutSessions.update(id, { unfinishedWork: note })
    return note
  })
}

export async function deleteSession(id: string): Promise<void> {
  await mutateLocalData([db.workoutSessions, db.loggedSets], async () => {
    await db.loggedSets.where('workoutSessionId').equals(id).delete()
    await db.workoutSessions.delete(id)
  })
}

export async function appendExerciseToSession(
  sessionId: string,
  exerciseId: string,
): Promise<void> {
  await mutateLocalData([db.workoutSessions, db.exercises], async () => {
    const s = await db.workoutSessions.get(sessionId)
    if (!s) throw new Error('Session not found')
    if (s.exerciseSnapshot.some((x) => x.exerciseId === exerciseId)) return
    const nextOrder = s.exerciseSnapshot.length
      ? Math.max(...s.exerciseSnapshot.map((x) => x.order)) + 1
      : 0
    const snap = [
      ...s.exerciseSnapshot,
      {
        exerciseId,
        order: nextOrder,
        targetSets: 0,
        targetRepRange: '',
        // Frozen now, because now is when this exercise entered the session.
        ...exerciseFrozenLoadFields(await db.exercises.get(exerciseId)),
      },
    ]
    await db.workoutSessions.update(sessionId, { exerciseSnapshot: snap })
  })
}

export async function getSetsForSession(sessionId: string): Promise<LoggedSet[]> {
  return db.loggedSets
    .where('workoutSessionId')
    .equals(sessionId)
    .sortBy('loggedAt')
}

export async function getSetsForSessionExercise(
  sessionId: string,
  exerciseId: string,
): Promise<LoggedSet[]> {
  const all = await db.loggedSets
    .where('[workoutSessionId+exerciseId+setNumber]')
    .between(
      [sessionId, exerciseId, Dexie.minKey],
      [sessionId, exerciseId, Dexie.maxKey],
    )
    .toArray()
  return all.sort((a, b) => a.setNumber - b.setNumber)
}

export interface LogSetResult {
  id: string
  setNumber: number
}

function assertValidSetValues(values: {
  weightLbs?: number
  reps?: number
  rpe?: number | null
}): void {
  if (
    values.weightLbs !== undefined &&
    !Number.isFinite(values.weightLbs)
  ) {
    throw new Error('Weight must be a finite number')
  }
  if (values.weightLbs !== undefined && values.weightLbs < 0) {
    throw new Error('Weight cannot be negative')
  }
  if (
    values.reps !== undefined &&
    (!Number.isSafeInteger(values.reps) || values.reps <= 0)
  ) {
    throw new Error('Reps must be a whole number greater than 0')
  }
  if (
    values.rpe !== undefined &&
    values.rpe !== null &&
    (!Number.isFinite(values.rpe) || values.rpe < 1 || values.rpe > 10)
  ) {
    throw new Error('RPE must be a finite number between 1 and 10')
  }
}

// Zero is a real recorded value for the two conventions where the number is an
// adjustment rather than the load itself: a bodyweight set with no added weight,
// and an unassisted rep on an assistance machine. Every other convention — and
// every legacy row, which reads as `unknown` — still requires a positive load,
// so nothing that was rejected before is accepted now.
export function allowsZeroWeight(convention: LoadConvention): boolean {
  return convention === 'bodyweight' || convention === 'assistance'
}

export function weightValidationIssue(
  weightLbs: number,
  convention: LoadConvention,
): string | null {
  if (!Number.isFinite(weightLbs)) return 'Weight must be a finite number'
  if (weightLbs < 0) return 'Weight cannot be negative'
  if (weightLbs === 0 && !allowsZeroWeight(convention)) {
    return 'Weight must be greater than 0'
  }
  return null
}

function assertWeightForConvention(
  weightLbs: number,
  convention: LoadConvention,
): void {
  const issue = weightValidationIssue(weightLbs, convention)
  if (issue) throw new Error(issue)
}

export async function logSet(args: {
  sessionId: string
  exerciseId: string
  weightLbs: number
  reps: number
  rpe: number | null
  setKind?: SetKind
}): Promise<LogSetResult> {
  assertValidSetValues(args)
  if (args.setKind !== undefined && !isSetKind(args.setKind)) {
    throw new Error('Set kind must be "working" or "warmup"')
  }

  const id = crypto.randomUUID()
  let setNumber = 1

  await mutateLocalData([db.loggedSets, db.workoutSessions, db.exercises], async () => {
    const session = await db.workoutSessions.get(args.sessionId)
    if (!session) throw new Error('Session not found')
    if (session.completedAt === null && session.preWorkoutCheckIn === null) {
      const setCount = await db.loggedSets
        .where('workoutSessionId')
        .equals(session.id)
        .count()
      if (setCount === 0) {
        throw new Error('Complete or skip the pre-workout check-in first')
      }
    }
    const now = Date.now()
    const earliestLoggedAt = Math.max(
      session.startedAt,
      session.preWorkoutCheckIn?.recordedAt ?? 0,
    )
    let loggedAt: number
    if (session.completedAt !== null) {
      loggedAt = Math.max(session.completedAt, earliestLoggedAt)
    } else if (isResumable(session.startedAt, now)) {
      loggedAt = Math.max(now, earliestLoggedAt)
    } else {
      // History can expose an abandoned unfinished session from an earlier day.
      // Keep corrections in that session's chronology rather than polluting
      // today's analytics.
      loggedAt = earliestLoggedAt
      await db.loggedSets
        .where('workoutSessionId')
        .equals(session.id)
        .each((set) => {
          loggedAt = Math.max(loggedAt, set.loggedAt)
        })
    }

    // Next setNumber: take the highest existing setNumber in this
    // (session, exercise) via the compound index. `.last()` returns the
    // entry with the highest trailing key (setNumber).
    const last = await db.loggedSets
      .where('[workoutSessionId+exerciseId+setNumber]')
      .between(
        [args.sessionId, args.exerciseId, Dexie.minKey],
        [args.sessionId, args.exerciseId, Dexie.maxKey],
      )
      .last()
    setNumber = last ? last.setNumber + 1 : 1

    // Record how this number should be read, at the moment it is recorded.
    //
    // The session's frozen plan wins: a set logged into a session that was
    // started before the exercise was reconfigured belongs to that session's
    // measurement, not to today's. Only work with no frozen plan row (an
    // exercise added mid-session, or a freestyle workout) reads the exercise,
    // and that genuinely is the recording moment.
    const plannedRow = session.exerciseSnapshot.find(
      (row) => row.exerciseId === args.exerciseId,
    )
    // The dumbbell count travels with the convention it qualifies: from the
    // plan row when the plan row supplies the convention, otherwise from the
    // exercise. The two sources are never mixed.
    const frozen = isLoadConvention(plannedRow?.loadConvention)
      ? frozenFieldsFromPlanRow(plannedRow, plannedRow.loadConvention)
      : exerciseFrozenLoadFields(await db.exercises.get(args.exerciseId))
    const convention = frozen.loadConvention
    assertWeightForConvention(args.weightLbs, convention)
    await db.loggedSets.add({
      id,
      workoutSessionId: args.sessionId,
      exerciseId: args.exerciseId,
      setNumber,
      weightLbs: args.weightLbs,
      reps: args.reps,
      rpe: args.rpe,
      ...(args.setKind !== undefined ? { setKind: args.setKind } : {}),
      // Always written, never omitted: an explicit `unknown` is a recorded
      // fact ("nothing was configured then"), and it is what stops a later
      // metadata edit from reinterpreting this row.
      loadConvention: convention,
      ...(frozen.dumbbellCount !== undefined
        ? { dumbbellCount: frozen.dumbbellCount }
        : {}),
      // Edits made from a completed session's History screen belong to that
      // session's chronology, not to the day the correction was entered.
      loggedAt,
    })
  })
  return { id, setNumber }
}

function frozenFieldsFromPlanRow(
  row: SessionExerciseSnapshot,
  loadConvention: LoadConvention,
): { loadConvention: LoadConvention; dumbbellCount?: DumbbellCount } {
  const dumbbellCount = resolveSnapshotDumbbellCount(row)
  return dumbbellCount !== undefined
    ? { loadConvention, dumbbellCount }
    : { loadConvention }
}

export async function updateSet(
  id: string,
  patch: {
    weightLbs?: number
    reps?: number
    rpe?: number | null
    setKind?: SetKind
  },
): Promise<void> {
  assertValidSetValues(patch)
  if (patch.setKind !== undefined && !isSetKind(patch.setKind)) {
    throw new Error('Set kind must be "working" or "warmup"')
  }
  await mutateLocalData([db.loggedSets, db.workoutSessions], async () => {
    const current = await db.loggedSets.get(id)
    if (!current) throw new Error('Set not found')
    const changes: Partial<LoggedSet> = { ...patch }
    if (patch.weightLbs !== undefined) {
      const session = current.loadConvention === undefined
        ? await db.workoutSessions.get(current.workoutSessionId)
        : undefined
      const snapshot = session?.exerciseSnapshot.find((row) => row.exerciseId === current.exerciseId)
      const convention = resolveSetLoadConvention(current, snapshot)
      assertWeightForConvention(patch.weightLbs, convention)
      // The portable format accepts zero only when the set itself records an
      // assistance or bodyweight unit. Copy that unit from its original plan.
      if (patch.weightLbs === 0 && current.loadConvention === undefined) {
        changes.loadConvention = convention
      }
    }
    const updated = await db.loggedSets.update(id, changes)
    if (updated === 0) throw new Error('Set not found')
  })
}

export async function deleteSet(id: string): Promise<void> {
  await mutateLocalData([db.loggedSets], async () => {
    const target = await db.loggedSets.get(id)
    if (!target) return
    await db.loggedSets.delete(id)

    // Invariant 4: renumber remaining sets in same (session, exercise) to stay dense and 1-based.
    const remaining = await db.loggedSets
      .where('[workoutSessionId+exerciseId+setNumber]')
      .between(
        [target.workoutSessionId, target.exerciseId, Dexie.minKey],
        [target.workoutSessionId, target.exerciseId, Dexie.maxKey],
      )
      .toArray()
    remaining.sort((a, b) => a.setNumber - b.setNumber)
    for (let i = 0; i < remaining.length; i++) {
      const want = i + 1
      if (remaining[i].setNumber !== want) {
        await db.loggedSets.update(remaining[i].id, { setNumber: want })
      }
    }
  })
}

// Re-insert a set that was just deleted (undo). Re-adds it, then renumbers the
// (session, exercise) group densely so set numbers stay 1-based and contiguous
// regardless of where the restored set lands.
export async function restoreSet(set: LoggedSet): Promise<void> {
  await mutateLocalData([db.loggedSets], async () => {
    const exists = await db.loggedSets.get(set.id)
    if (exists) return
    await db.loggedSets.add(set)
    const group = await db.loggedSets
      .where('[workoutSessionId+exerciseId+setNumber]')
      .between(
        [set.workoutSessionId, set.exerciseId, Dexie.minKey],
        [set.workoutSessionId, set.exerciseId, Dexie.maxKey],
      )
      .toArray()
    group.sort((a, b) => a.loggedAt - b.loggedAt)
    for (let i = 0; i < group.length; i++) {
      const want = i + 1
      if (group[i].setNumber !== want) {
        await db.loggedSets.update(group[i].id, { setNumber: want })
      }
    }
  })
}

export async function listSessionsDesc(): Promise<WorkoutSession[]> {
  return db.workoutSessions.orderBy('startedAt').reverse().toArray()
}

export async function listAllSets(): Promise<LoggedSet[]> {
  return db.loggedSets.toArray()
}

// Read the rows and their original plans together: a concurrent backup restore
// must not pair one dataset's logged sets with another dataset's plan.
export async function readStatsSetHistory() {
  return db.transaction('r', db.loggedSets, db.workoutSessions, async () => {
    const sets = await listAllSets()
    const sessionIds = new Set<string>()
    for (const set of sets) {
      if (!isLoadConvention(set.loadConvention) ||
          (set.loadConvention === 'per_dumbbell' && !isDumbbellCount(set.dumbbellCount))) {
        sessionIds.add(set.workoutSessionId)
      }
    }
    if (!sessionIds.size) return { sets, volumeSets: sets }

    const sessions = await db.workoutSessions.bulkGet([...sessionIds])
    const plansBySession = new Map<string, Map<string, SessionExerciseSnapshot>>()
    for (const session of sessions) {
      if (session) {
        plansBySession.set(session.id, new Map(session.exerciseSnapshot.map((plan) => [plan.exerciseId, plan])))
      }
    }
    // These read-only projections feed the volume charts. Strength comparisons
    // continue to use the original recorded set rows.
    const volumeSets = sets.map((set) => {
      const plan = plansBySession.get(set.workoutSessionId)?.get(set.exerciseId)
      if (!plan) return set
      const loadConvention = resolveSetLoadConvention(set, plan)
      const dumbbellCount = resolveSetDumbbellCount(set, plan)
      if (set.loadConvention === loadConvention && set.dumbbellCount === dumbbellCount) return set
      return { ...set, loadConvention, dumbbellCount }
    })
    return { sets, volumeSets }
  })
}

export async function getLastCompletedSessionForProgram(
  programId: string,
): Promise<WorkoutSession | undefined> {
  let best: WorkoutSession | undefined
  await db.workoutSessions
    .where('programId')
    .equals(programId)
    .each((s) => {
      if (s.completedAt === null) return
      if (!best || (s.completedAt ?? 0) > (best.completedAt ?? 0)) best = s
    })
  return best
}

export async function countSets(): Promise<number> {
  return db.loggedSets.count()
}

export async function countSessions(): Promise<number> {
  return db.workoutSessions.count()
}

export interface ExerciseE1RMPoint {
  completedAt: number
  e1rm: number
  convention: LoadConvention
}

export interface ExerciseE1RMTrend {
  points: ExerciseE1RMPoint[]
  // What every charted point measures. Null when nothing is chartable.
  convention: LoadConvention | null
  // Sessions dropped because their sets were recorded under a different
  // convention than the newest session. Reported, never converted: nothing in
  // the data says how many dumbbells a per-dumbbell number stood for.
  excludedOtherConventionSessionCount: number
  // Sessions dropped because the exercise's sets mixed conventions inside one
  // session, so the session has no single top estimate at all.
  mixedConventionSessionCount: number
  // Sessions dropped because their load has no valid one-rep-max estimate.
  excludedNoEstimateSessionCount: number
  includesAssumedUnits: boolean
}

// The one convention a session's working sets agreed on, or null when they
// disagreed. Deliberately strict: unlike `commonLoadConvention`, an unrecorded
// legacy row does NOT merge into an explicit `total`, because this value gates
// a progression chart rather than a descriptive total.
function exactCommonConvention(
  conventions: ReadonlySet<LoadConvention>,
): LoadConvention | null {
  if (conventions.size !== 1) return null
  for (const value of conventions) return value
  return null
}

export async function getRecentSessionE1RMsForExercise(
  exerciseId: string,
  excludeSessionId: string | undefined,
  limit: number,
): Promise<ExerciseE1RMTrend> {
  const bySession = new Map<
    string,
    { best: number; conventions: Set<LoadConvention>; hadEstimate: boolean }
  >()
  await db.loggedSets
    .where('exerciseId')
    .equals(exerciseId)
    .each((s) => {
      if (excludeSessionId && s.workoutSessionId === excludeSessionId) return
      // Working sets only: a warm-up is not a performance data point.
      if (setKindOf(s) !== 'working') return
      // Read with the set's own frozen convention. Machine settings,
      // assistance, and bodyweight-only loads have no valid one-rep-max
      // estimate; leaving them out beats charting a fake number.
      const convention = resolveSetLoadConvention(s)
      const entry = bySession.get(s.workoutSessionId) ?? {
        best: 0,
        conventions: new Set<LoadConvention>(),
        hadEstimate: false,
      }
      entry.conventions.add(convention)
      const e = estimated1RMForLoad(s.weightLbs, s.reps, convention)
      if (e !== null) {
        entry.hadEstimate = true
        if (e > entry.best) entry.best = e
      }
      bySession.set(s.workoutSessionId, entry)
    })

  const sessions = await db.workoutSessions.bulkGet(Array.from(bySession.keys()))
  // Every completed session that logged this exercise, newest first, each with
  // the single convention its working sets agreed on — or null when they did
  // not, which means that session has no top estimate at all.
  const observed: {
    completedAt: number
    best: number
    convention: LoadConvention | null
    hadEstimate: boolean
  }[] = []
  for (const s of sessions) {
    if (!s || s.completedAt === null) continue
    const entry = bySession.get(s.id)
    if (entry === undefined) continue
    observed.push({
      completedAt: s.completedAt,
      best: entry.best,
      convention: exactCommonConvention(entry.conventions),
      hadEstimate: entry.hadEstimate,
    })
  }
  observed.sort((a, b) => b.completedAt - a.completedAt)
  // Anchored on the NEWEST session, even when that session is mixed or records
  // something with no valid estimate. Skipping ahead to the newest chartable
  // session would quietly resume an abandoned way of measuring the lift.
  const anchor = observed[0]?.convention ?? null
  let mixedConventionSessionCount = 0
  let excludedNoEstimateSessionCount = 0
  let excludedOtherConventionSessionCount = 0
  const comparable: ExerciseE1RMPoint[] = []
  for (const item of observed) {
    if (item.convention === null) {
      mixedConventionSessionCount += 1
      continue
    }
    // Strict equality: an unrecorded legacy load is read as total pounds for
    // description, never joined to a recorded total to imply progress.
    if (anchor === null || item.convention !== anchor) {
      excludedOtherConventionSessionCount += 1
      continue
    }
    if (!item.hadEstimate) {
      excludedNoEstimateSessionCount += 1
      continue
    }
    comparable.push({
      completedAt: item.completedAt,
      e1rm: Math.round(item.best),
      convention: item.convention,
    })
  }
  const points = comparable.slice(0, limit).reverse()
  return {
    points,
    convention: anchor,
    excludedOtherConventionSessionCount,
    mixedConventionSessionCount,
    excludedNoEstimateSessionCount,
    includesAssumedUnits: anchor === 'unknown' && points.length > 0,
  }
}

export async function swapExerciseInSession(
  sessionId: string,
  fromExerciseId: string,
  toExerciseId: string,
): Promise<void> {
  if (fromExerciseId === toExerciseId) return
  await mutateLocalData(
    [db.workoutSessions, db.loggedSets, db.exercises],
    async () => {
      const s = await db.workoutSessions.get(sessionId)
      if (!s) throw new Error('Session not found')
      if (!(await db.exercises.get(toExerciseId))) {
        throw new Error('Replacement exercise not found')
      }
      const snapshot = s.exerciseSnapshot
        .slice()
        .sort((a, b) => a.order - b.order)
      const sourceIndex = snapshot.findIndex(
        (row) => row.exerciseId === fromExerciseId,
      )
      if (sourceIndex === -1) {
        throw new Error('Exercise is not in this session')
      }
      if (snapshot.some((x) => x.exerciseId === toExerciseId)) {
        throw new Error('Replacement exercise is already in this session')
      }

      const source = snapshot[sourceIndex]
      const loggedCount = await db.loggedSets
        .where('[workoutSessionId+exerciseId+setNumber]')
        .between(
          [sessionId, fromExerciseId, Dexie.minKey],
          [sessionId, fromExerciseId, Dexie.maxKey],
        )
        .count()
      let doneExerciseIds = s.doneExerciseIds ?? []
      if (loggedCount === 0) {
        // No work to preserve: replace in place with identical targets.
        // The row now describes the replacement, so a dumbbell count the
        // original exercise froze must not survive onto it.
        const replaced: SessionExerciseSnapshot = {
          ...source,
          exerciseId: toExerciseId,
        }
        delete replaced.dumbbellCount
        snapshot[sourceIndex] = {
          ...replaced,
          ...exerciseFrozenLoadFields(await db.exercises.get(toExerciseId)),
        }
        doneExerciseIds = doneExerciseIds.filter(
          (id) => id !== fromExerciseId && id !== toExerciseId,
        )
      } else {
        // Keep performed work visible as a completed exercise, then insert the
        // replacement immediately after it. Prescribe only the remaining planned
        // sets, never the original exercise's full workload again.
        snapshot[sourceIndex] = { ...source, targetSets: loggedCount }
        const remainingSets = source.targetSets - loggedCount
        snapshot.splice(sourceIndex + 1, 0, {
          exerciseId: toExerciseId,
          order: source.order + 1,
          targetSets: Math.max(0, remainingSets),
          targetRepRange: source.targetRepRange,
          ...exerciseFrozenLoadFields(await db.exercises.get(toExerciseId)),
        })
        doneExerciseIds = doneExerciseIds.filter((id) => id !== toExerciseId)
        if (!doneExerciseIds.includes(fromExerciseId)) {
          doneExerciseIds = [...doneExerciseIds, fromExerciseId]
        }
      }
      const exerciseSnapshot = snapshot.map((row, order) => ({ ...row, order }))
      await db.workoutSessions.update(sessionId, {
        exerciseSnapshot,
        doneExerciseIds,
      })
    },
  )
}

export async function getAllSetsForExercise(
  exerciseId: string,
): Promise<LoggedSet[]> {
  return db.loggedSets
    .where('[exerciseId+loggedAt]')
    .between([exerciseId, Dexie.minKey], [exerciseId, Dexie.maxKey])
    .reverse()
    .toArray()
}

export async function getLastSessionSetsForExercise(
  exerciseId: string,
  excludeSessionId?: string,
): Promise<LoggedSet[]> {
  // Two-step lookup (data spec §5.4): find most recent set, then all sets for that session+exercise.
  // If excludeSessionId is provided, skip sets from that session (used by active workout to show *previous* session).
  // Walk the index newest-first and stop at the first match instead of
  // materializing the whole exercise history just to read row 0.
  const mostRecent = await db.loggedSets
    .where('[exerciseId+loggedAt]')
    .between([exerciseId, Dexie.minKey], [exerciseId, Dexie.maxKey])
    .reverse()
    .filter((s) => !excludeSessionId || s.workoutSessionId !== excludeSessionId)
    .first()
  if (!mostRecent) return []
  return getSetsForSessionExercise(mostRecent.workoutSessionId, exerciseId)
}

export async function getPreviousExerciseDetails(exerciseId: string, currentSessionId: string) {
  return db.transaction('r', db.loggedSets, db.workoutSessions, async () => {
    const sets = await getLastSessionSetsForExercise(exerciseId, currentSessionId)
    const session = sets.length ? await getSession(sets[0].workoutSessionId) : undefined
    return { sets, plan: session?.exerciseSnapshot.find((row) => row.exerciseId === exerciseId) }
  })
}
