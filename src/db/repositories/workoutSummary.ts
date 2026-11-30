import { startOfISOWeek } from 'date-fns'
import { db } from '../schema'
import type { LoggedSet, WorkoutSession } from '../types'
import {
  buildWorkoutSummary,
  priorSessionsNewestFirst,
  type WorkoutSummary,
} from '../../lib/workoutSummary'
import { setKindOf } from '../../lib/measurement'
import { getExercisesByIds } from './exercises'
import { getActiveProgram, getSessionsForProgram } from './programs'
import { getAllSetsForExercise, getSession, getSetsForSession } from './sessions'

// Read history as of this workout's completion, even if other workouts have
// been logged on this device since then.
export async function loadWorkoutSummary(
  sessionId: string,
): Promise<WorkoutSummary> {
  const session = await getSession(sessionId)
  if (!session) throw new Error('Session not found')
  if (session.completedAt === null) {
    throw new Error('This workout has not been completed')
  }
  const completedAt = session.completedAt
  const sets = await getSetsForSession(sessionId)

  const workedExerciseIds = Array.from(
    new Set(
      sets
        .filter((set) => setKindOf(set) === 'working')
        .map((set) => set.exerciseId),
    ),
  )

  const otherSets: LoggedSet[] = []
  const otherSessionIds = new Set<string>()
  const otherSessions = new Map<string, WorkoutSession>()

  // 1. Full history of every exercise worked today (top sets, bests).
  const histories = await Promise.all(
    workedExerciseIds.map((id) => getAllSetsForExercise(id)),
  )
  for (const list of histories) {
    for (const set of list) {
      if (set.workoutSessionId === sessionId) continue
      otherSets.push(set)
      otherSessionIds.add(set.workoutSessionId)
    }
  }

  // 2. The previous completed session of the same template, in full (deltas).
  if (session.sessionTemplateId !== null) {
    const sameTemplate = await db.workoutSessions
      .where('sessionTemplateId')
      .equals(session.sessionTemplateId)
      .toArray()
    const [previous] = priorSessionsNewestFirst(sameTemplate, sessionId, completedAt)
    if (previous) {
      otherSessions.set(previous.id, previous)
      otherSets.push(...(await getSetsForSession(previous.id)))
    }
  }

  // 3. Every session completed this ISO week (weekly muscle counts). A set
  // logged this week belongs to a session completed no earlier than the set.
  const weekStart = startOfISOWeek(completedAt).getTime()
  const thisWeek = await db.workoutSessions
    .where('completedAt')
    .between(weekStart, completedAt, true, false)
    .toArray()
  for (const other of thisWeek) {
    if (otherSessions.has(other.id)) continue
    otherSessions.set(other.id, other)
    otherSets.push(...(await getSetsForSession(other.id)))
  }

  const missing = Array.from(otherSessionIds).filter(
    (id) => !otherSessions.has(id),
  )
  if (missing.length > 0) {
    const rows = await db.workoutSessions.bulkGet(missing)
    for (const row of rows) {
      if (row && row.completedAt !== null && row.completedAt < completedAt) {
        otherSessions.set(row.id, row)
      }
    }
  }

  const exerciseIds = Array.from(
    new Set([
      ...session.exerciseSnapshot.map((row) => row.exerciseId),
      ...sets.map((set) => set.exerciseId),
      ...otherSets.map((set) => set.exerciseId),
    ]),
  )
  const exercises = await getExercisesByIds(exerciseIds)

  const program = await getActiveProgram()
  const activeProgram =
    program && session.programId === program.id
      ? { id: program.id, templates: await getSessionsForProgram(program.id) }
      : null

  return buildWorkoutSummary({
    session,
    sets,
    exercises,
    otherSessions: Array.from(otherSessions.values()),
    otherSets,
    activeProgram,
  })
}
