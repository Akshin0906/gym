import { subWeeks } from 'date-fns'
import { describe, expect, it } from 'vitest'
import { trainingProgress, muscleActivity } from './trainingProgress'
import type { Exercise, LoggedSet } from '../db/types'

const now = new Date('2026-11-09T18:00:00')
const sunday = new Date('2026-11-08T00:00:00')
const monday = new Date('2026-11-09T00:00:00')
function session(id: string, when: Date) {
  return { id, name: id, startedAt: when.getTime(), completedAt: when.getTime() }
}
function set(workoutSessionId: string, exerciseId = 'press') {
  return { workoutSessionId, exerciseId }
}

describe('workout consistency', () => {
  it('counts two Monday sessions once each and keeps late Sunday in the prior week', () => {
    const sessions = [
      session('before', new Date('2026-11-08T23:59:59')),
      session('a', monday),
      session('b', monday),
    ]
    const result = trainingProgress(
      sessions,
      [set('before'), set('a'), set('a'), set('a', 'row'), set('b')],
      now,
    )
    expect(result.days).toHaveLength(84)
    expect(result.days[0].date.getDay()).toBe(1)
    expect(result.current[0].date).toEqual(monday)
    expect(result.current.at(-1)?.date).toEqual(new Date('2026-11-15T00:00:00'))
    expect(result.current[0].workouts[0]).toMatchObject({ sets: 3, exercises: 2 })
    expect(result.current[0].sets).toBe(4)
    expect(result.current[0].future).toBe(false)
    expect(result.current[1].future).toBe(true)
    expect(result).toMatchObject({ weeklyCount: 2, workouts: 3, sets: 5, streak: 1 })
  })

  it('lets Sunday finish a streak week and resets the goal at local Monday midnight', () => {
    const sessions = [
      session('lastMonday', subWeeks(monday, 1)),
      session('sunday', sunday),
    ]
    const sets = sessions.map(s => set(s.id))
    expect(trainingProgress(sessions, sets, sunday)).toMatchObject({ weeklyCount: 2, streak: 1 })
    expect(trainingProgress(sessions, sets, monday)).toMatchObject({ weeklyCount: 0, streak: 1 })
    expect(trainingProgress(sessions, sets, new Date('2026-11-15T23:59:59')).streak).toBe(1)
    expect(trainingProgress(sessions, sets, new Date('2026-11-16T00:00:00')).streak).toBe(0)
  })

  it('extends the streak on the second completed workout, regardless of the number of sets', () => {
    const previous = subWeeks(monday, 1)
    const sessions = [session('a', previous), session('b', previous), session('c', monday)]
    const sets = [set('a'), set('b'), set('c'), set('c', 'row')]
    expect(trainingProgress(sessions, sets, now)).toMatchObject({ weeklyCount: 1, streak: 1 })
    expect(trainingProgress([sessions[2]], sets, now).streak).toBe(0)

    sessions.push(session('d', now))
    sets.push(set('d'))
    expect(trainingProgress(sessions, sets, now)).toMatchObject({ weeklyCount: 2, streak: 2 })
    sessions.push(session('e', now))
    sets.push(set('e'))
    expect(trainingProgress(sessions, sets, now)).toMatchObject({ weeklyCount: 3, streak: 2 })
  })

  it('keeps a streak while the new week is open, even beyond the visible calendar', () => {
    const sessions = Array.from({ length: 13 }, (_, i) => {
      const week = subWeeks(monday, i + 1)
      return [session(`${i}-a`, week), session(`${i}-b`, week)]
    }).flat()
    const sets = sessions.map((s) => set(s.id))
    expect(trainingProgress(sessions, sets, now)).toMatchObject({
      workouts: 22,
      weeklyCount: 0,
      streak: 13,
    })
    expect(trainingProgress(sessions.slice(1), sets, now).streak).toBe(0)
    expect(
      trainingProgress(
        sessions.filter((s) => s.id !== '2-b'),
        sets,
        now,
      ).streak,
    ).toBe(2)
  })

  it('skips unfinished sessions, empty workouts, warm-ups, future workouts, and orphan sets', () => {
    const result = trainingProgress(
      [
        { ...session('live', sunday), completedAt: null },
        session('empty', sunday),
        session('warm', sunday),
        session('future', new Date('2026-11-10T12:00:00')),
      ],
      [set('live'), set('missing'), set('future'), { ...set('warm'), setKind: 'warmup' }],
      now,
    )
    expect(result).toMatchObject({ workouts: 0, weeklyCount: 0, sets: 0, streak: 0 })
  })
})

it('counts only direct working sets since Sunday and includes legacy sets', () => {
  const exercise: Exercise = {
    id: 'press',
    name: 'Press',
    primaryMuscle: 'chest',
    secondaryMuscles: ['triceps'],
    createdAt: 0,
    isCustom: true,
    hiddenFromLibrary: false,
    notes: '',
    defaultRestSeconds: 90,
  }
  const base: LoggedSet = {
    ...set('a'),
    id: 'first',
    loggedAt: sunday.getTime(),
    weightLbs: 10,
    reps: 8,
    rpe: null,
    setNumber: 1,
  }
  const result = muscleActivity(
    [
      base,
      { ...base, id: 'second', setKind: 'working' },
      { ...base, id: 'warm', setKind: 'warmup' },
      { ...base, id: 'prior', loggedAt: Date.parse('2026-11-07T23:59:59') },
    ],
    new Map([[exercise.id, exercise]]),
    now,
  )
  expect(result).toMatchObject({ workingSets: 2, sessions: 1 })
  expect(result.muscles[0]).toMatchObject({ id: 'chest', count: 2, lifts: [['Press', 2]], level: 1 })
  expect(result.muscles.find((m) => m.id === 'triceps')?.count).toBe(0)
})
