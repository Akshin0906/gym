import { eachDayOfInterval, endOfDay, endOfISOWeek, startOfDay, startOfISOWeek, startOfWeek, subWeeks } from 'date-fns'
import type { Exercise, LoggedSet, MuscleGroup, WorkoutSession } from '../db/types'
import { setKindOf } from './measurement'
import { MUSCLE_ORDER } from './muscles'

export const WEEK_GOAL = 3
export const STREAK_MIN_WORKOUTS = 2
// The History month and Stats picker keep Sunday-first weeks.
export const WEEK_OPTIONS = { weekStartsOn: 0 } as const
export const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
export const HISTORY_WEEKS = 12

type Session = Pick<WorkoutSession, 'id' | 'name' | 'startedAt' | 'completedAt'>
type WorkingSet = Pick<LoggedSet, 'workoutSessionId' | 'exerciseId' | 'setKind'>

export function trainingProgress(sessions: Session[], sets: WorkingSet[], now: Date) {
  const week = startOfISOWeek(now)
  const start = subWeeks(week, HISTORY_WEEKS - 1)
  const today = startOfDay(now)
  const counts = new Map<string, { sets: number; exercises: Set<string> }>()
  for (const set of sets) {
    if (setKindOf(set) !== 'working') continue
    const id = set.workoutSessionId
    const entry = counts.get(id) ?? { sets: 0, exercises: new Set<string>() }
    entry.sets++
    entry.exercises.add(set.exerciseId)
    counts.set(id, entry)
  }
  const workoutsByWeek = new Map<number, number>()
  const days = eachDayOfInterval({ start, end: endOfISOWeek(now) }).map((date) => ({
    date,
    future: date > today,
    workouts: [] as (Session & { sets: number; exercises: number; completedAt: number })[],
    sets: 0,
  }))
  const byDate = new Map(days.map((day) => [day.date.getTime(), day]))
  for (const session of sessions) {
    const count = counts.get(session.id)
    if (!count || session.completedAt === null || session.completedAt > now.getTime()) continue
    // Match History's local start date even for a workout crossing midnight.
    const weekStart = startOfISOWeek(session.startedAt).getTime()
    workoutsByWeek.set(weekStart, (workoutsByWeek.get(weekStart) ?? 0) + 1)
    const day = byDate.get(startOfDay(session.startedAt).getTime())
    if (!day || day.future) continue
    day.workouts.push({
      ...session,
      completedAt: session.completedAt,
      sets: count.sets,
      exercises: count.exercises.size,
    })
    day.sets += count.sets
  }
  const qualifies = (start: Date) => (workoutsByWeek.get(start.getTime()) ?? 0) >= STREAK_MIN_WORKOUTS
  // Keep the previous streak until this week qualifies or ends.
  let cursor = qualifies(week) ? week : subWeeks(week, 1)
  let streak = 0
  while (qualifies(cursor)) {
    streak++
    cursor = subWeeks(cursor, 1)
  }
  const current = days.slice(-WEEKDAYS.length)
  return {
    days,
    current,
    streak,
    weeklyCount: current.reduce((total, day) => total + day.workouts.length, 0),
    workouts: days.reduce((total, day) => total + day.workouts.length, 0),
    sets: days.reduce((total, day) => total + day.sets, 0),
  }
}

export function muscleActivity(sets: LoggedSet[], exercises: Map<string, Exercise>, now: Date) {
  const start = startOfWeek(now, WEEK_OPTIONS).getTime()
  const end = endOfDay(now).getTime()
  const sessions = new Set<string>()
  const rows = new Map<MuscleGroup, Map<string, number>>()
  let workingSets = 0
  for (const set of sets) {
    if (set.loggedAt < start || set.loggedAt > end || setKindOf(set) !== 'working') continue
    sessions.add(set.workoutSessionId)
    workingSets++
    const exercise = exercises.get(set.exerciseId)
    if (!exercise) continue
    const lifts = rows.get(exercise.primaryMuscle) ?? new Map<string, number>()
    lifts.set(exercise.name, (lifts.get(exercise.name) ?? 0) + 1)
    rows.set(exercise.primaryMuscle, lifts)
  }
  const muscles = MUSCLE_ORDER.map((id) => {
    const lifts = [...(rows.get(id) ?? [])].sort((a, b) => b[1] - a[1])
    const count = lifts.reduce((sum, [, n]) => sum + n, 0)
    return { id, count, lifts, level: Math.min(4, Math.ceil(count / 3)) }
  }).sort((a, b) => b.count - a.count)
  return { sessions: sessions.size, workingSets, muscles }
}

export type MuscleActivity = ReturnType<typeof muscleActivity>['muscles']
