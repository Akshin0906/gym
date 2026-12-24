import 'fake-indexeddb/auto'
import { beforeEach, expect, it } from 'vitest'
import { db } from '../db/schema'
import type { LoggedSet, WorkoutSession } from '../db/types'
import { buildLiveCoachContext } from './chatContext'
import { trainingProgress } from './trainingProgress'
import { exerciseHistory, trainingSummary, workoutPerformance } from './coachHistory'
import { buildExportPayloadAtRevision, validatePayload } from '../db/repositories/exportImport'
import { mergeCodexCloudMemory, pauseAiMemory, saveAthleteProfile } from '../db/repositories/aiMemory'

const session: WorkoutSession = {
  id: 'old', name: 'Workout', programId: null, programName: null,
  sessionTemplateId: null, startedAt: 1, completedAt: 2,
  exerciseSnapshot: [
    { exerciseId: 'press', order: 0, targetSets: 3, targetRepRange: '8-10',
      loadConvention: 'per_dumbbell', dumbbellCount: 2 },
    { exerciseId: 'row', order: 1, targetSets: 2, targetRepRange: 'AMRAP' },
  ],
}
const logged: LoggedSet = {
  id: 'set', workoutSessionId: 'old', exerciseId: 'press', setNumber: 1,
  reps: 10, rpe: 8, loggedAt: 1, weightLbs: 20, loadConvention: 'per_dumbbell',
  dumbbellCount: 2, setKind: 'working',
}
beforeEach(async () => {
  await Promise.all(db.tables.map(table => table.clear()))
})

it('preserves missed movements, unplanned work, warmups and the original targets', () => {
  const result = workoutPerformance(session, [logged,
    { ...logged, id: 'warmup', setKind: 'warmup', reps: 9 },
    { ...logged, id: 'low', reps: 5, setKind: undefined },
    { ...logged, id: 'new', exerciseId: 'curl' },
  ])
  expect(result[0]).toMatchObject({ plan: { targetSets: 3, repRange: '8-10', dumbbellCount: 2 },
    loggedNonWarmupSets: 2, setsInRepRange: 1 })
  expect(result[1]).toMatchObject({ exerciseId: 'row', loggedNonWarmupSets: 0, setsInRepRange: null })
  expect(result[2]).toMatchObject({ exerciseId: 'curl', plan: null, loggedNonWarmupSets: 1 })
})

it('separates live state, the last 12 completed workouts and older exercise history', async () => {
  await db.exercises.add({ id: 'press', name: 'Press', primaryMuscle: 'chest',
    secondaryMuscles: [], isCustom: true, notes: '', defaultRestSeconds: 60,
    createdAt: 1, hiddenFromLibrary: false, measurement: { loadConvention: 'total' } })
  await db.workoutSessions.bulkAdd([session, ...Array.from({ length: 12 }, (_, i) =>
    ({ ...session, id: String(i), startedAt: 10 + i, completedAt: 100 + i })),
    { ...session, id: 'live', startedAt: 500, completedAt: null }])
  await db.loggedSets.bulkAdd([logged, { ...logged, id: 'recent', workoutSessionId: '11' },
    { ...logged, id: 'now', workoutSessionId: 'live' }])
  const { context } = await buildLiveCoachContext()
  expect(context.recentWorkouts).toHaveLength(12)
  expect(context.recentWorkouts[0].exercises[0]).toMatchObject({
    plan: { targetSets: 3, dumbbellCount: 2 }, sets: [{ dumbbellCount: 2 }],
  })
  expect(context.activeWorkout?.exercises[0]).toMatchObject({ dumbbellCount: 2, sets: [{ dumbbellCount: 2 }] })
  expect(context.exerciseCatalog[0].measurement).toEqual({ loadConvention: 'total' })
  expect(context.exerciseHistory).toMatchObject({ olderWorkoutCount: 1, omittedExerciseVisits: 0 })
  expect(context.exerciseHistory.groups[0].olderVisits[0]).toMatchObject({
    sessionId: 'old', plan: { dumbbellCount: 2 }, sets: [[20, 10, 8, 'per_dumbbell', 2, 'working']],
  })
  expect(context.exerciseHistory.groups[1].olderVisits[0].sets).toEqual([])
})

it('drops whole older visits and reports omissions when space runs out', () => {
  const limited = exerciseHistory([session], new Map([['old', [logged]]]), 1)
  expect(limited).toMatchObject({ omittedExerciseVisits: 2, groups: [] })
})

it('saves the profile with synced settings, preserves it on cloud merge and hides it on pause', async () => {
  await saveAthleteProfile({ goals: '  Strength  ', equipment: 'Rack', schedule: 'M W F', limitations: ' ' })
  const { payload, capturedRevision } = await buildExportPayloadAtRevision()
  expect(capturedRevision).toBeGreaterThan(0)
  const settings = validatePayload(payload).data.aiMemorySettings[0]
  expect(settings.athleteProfile).toEqual({ goals: 'Strength', equipment: 'Rack', schedule: 'M W F' })
  await mergeCodexCloudMemory({ state: { ...settings, windowStartedAt: settings.windowStartedAt + 1 }, summaries: [] })
  const { context } = await buildLiveCoachContext()
  expect(context.athleteProfile).toEqual({ ...settings.athleteProfile, weeklyWorkoutGoal: 3 })
  expect(context.trainingWeek).toMatchObject({ startsOn: 'Monday', streakMinimum: 2 })
  await pauseAiMemory()
  expect((await buildLiveCoachContext()).context.athleteProfile).toBeNull()
  settings.athleteProfile = { goals: 'a'.repeat(401) }
  expect(() => validatePayload(payload)).toThrow()
})

it('recalculates Monday-based trends after edits, preserving zero ratings and skipped check-ins', () => {
  const now = new Date(2026, 2, 11, 12)
  const workout = (id: string, day: number): WorkoutSession => ({
    ...session, id, startedAt: new Date(2026, 2, day, 7).getTime(), completedAt: new Date(2026, 2, day, 8).getTime(),
  })
  const sessions: WorkoutSession[] = [
    workout('sun', 8), workout('mon', 9), workout('tue', 10), workout('wed', 11),
    { ...workout('live', 10), completedAt: null }, workout('future', 12), workout('warmup', 10),
  ]
  sessions[1].preWorkoutCheckIn = { version: 1, perceivedRecovery: 0, recordedAt: 1 }
  sessions[2].preWorkoutCheckIn = { version: 1, perceivedRecovery: 7, recordedAt: 2 }
  sessions[3].preWorkoutCheckIn = { version: 1, perceivedRecovery: null, recordedAt: 3 }
  const efforts = [8, 9, 7] as const
  efforts.forEach((sessionRpe, i) => {
    sessions[i + 1].postWorkoutFeedback = { version: 2, sessionRpe, performance: 4, painImpact: 'none' }
  })
  const sets = sessions.map(s => ({ ...logged, workoutSessionId: s.id }))
  sets[6].setKind = 'warmup'
  const summary = () => trainingSummary(trainingProgress(sessions, sets, now).days, sessions)
  const weeks = summary()
  expect(weeks).toHaveLength(12)
  expect(weeks.at(-2)).toMatchObject({ workouts: 1, recovery: { samples: 0, mean: null } })
  expect(weeks.at(-1)).toEqual({
    weekStarting: '2026-03-09', workouts: 3, nonWarmupSets: 3,
    recovery: { samples: 2, mean: 3.5 }, sessionRpe: { samples: 3, mean: 8 },
  })
  sets[2].setKind = 'warmup'
  expect(summary().at(-1)?.recovery).toEqual({ samples: 1, mean: 0 })
})

it('sends recently edited notes from restored data even without a settings row', async () => {
  await db.aiNotes.bulkAdd(Array.from({ length: 21 }, (_, i) => ({
    id: String(i), body: 'Reminder', createdAt: i, updatedAt: i === 0 ? 99 : i,
  })))
  const { context } = await buildLiveCoachContext()
  expect(context.memory.recentNotes).toHaveLength(20)
  expect(context.memory.recentNotes[0].id).toEqual('0')
  expect(await db.aiNotes.count()).toBe(21)
})
