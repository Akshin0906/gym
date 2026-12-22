import { startOfDay } from 'date-fns'
import type { Exercise, LoadConvention, LoggedSet } from '../db/types'
import { estimated1RMForLoad } from './analytics'
import {
  loadConventionsComparableForProgression,
  resolveSetLoadConvention,
  setKindOf,
} from './measurement'

interface DailyBest {
  day: number
  estimate: number
  set: LoggedSet
}

export interface LiftProgress {
  exercise: Exercise
  convention: LoadConvention
  days: DailyBest[]
  excluded: number
  lastLoggedAt: number
}

// Keep the source set with the estimate. A day can include several workouts
// and multiple sets can round to the same estimate.
export function buildLiftProgress(
  sets: LoggedSet[],
  exercises: Map<string, Exercise>,
): LiftProgress[] {
  const groups = new Map<string, LoggedSet[]>()
  for (const set of sets) {
    if (setKindOf(set) !== 'working') continue
    const group = groups.get(set.exerciseId)
    if (group) group.push(set)
    else groups.set(set.exerciseId, [set])
  }

  const lifts: LiftProgress[] = []
  for (const [id, group] of groups) {
    const exercise = exercises.get(id)
    if (!exercise) continue
    // Anchor on the newest working set even if its measurement (e.g. a
    // machine setting) no longer supports a one-rep max.
    const newest = group.reduce((a, b) => {
      if (a.loggedAt !== b.loggedAt) return a.loggedAt > b.loggedAt ? a : b
      return a.setNumber > b.setNumber ? a : b
    })
    const convention = resolveSetLoadConvention(newest)
    const best = new Map<number, DailyBest>()
    let excluded = 0
    for (const set of group) {
      if (!loadConventionsComparableForProgression(resolveSetLoadConvention(set), convention)) {
        excluded++
        continue
      }
      const estimate = estimated1RMForLoad(set.weightLbs, set.reps, convention)
      if (estimate === null) continue
      const day = startOfDay(set.loggedAt).getTime()
      const previous = best.get(day)
      if (!previous || estimate > previous.estimate) best.set(day, { day, estimate, set })
    }
    const days = Array.from(best.values(), point => ({
      ...point, estimate: Math.round(point.estimate),
    })).sort((a, b) => a.day - b.day)
    if (days.length) lifts.push({ exercise, convention, days, excluded, lastLoggedAt: newest.loggedAt })
  }
  return lifts.sort((a, b) => b.lastLoggedAt - a.lastLoggedAt || a.exercise.name.localeCompare(b.exercise.name))
}

// Recharts interprets dots as property paths. Keep opaque exercise IDs out
// of the data keys and leave gaps empty when lifts were trained separately.
export function liftChartRows(lifts: LiftProgress[]) {
  const rows = new Map<number, { day: number } & Record<string, number>>()
  lifts.forEach(({ days }, index) => {
    for (const { day, estimate } of days) {
      const row = rows.get(day) ?? { day }
      row[`lift${index}`] = estimate
      rows.set(day, row)
    }
  })
  return [...rows.values()].sort((a, b) => a.day - b.day)
}
