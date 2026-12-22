import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../db/schema'
import { buildLiveCoachContext } from './chatContext'

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()))
  await db.exercises.add({
    id: 'exercise',
    name: 'Chest Press',
    primaryMuscle: 'chest',
    secondaryMuscles: ['triceps'],
    notes: '',
    defaultRestSeconds: 90,
    isCustom: false,
    hiddenFromLibrary: false,
    createdAt: 1,
  })
  await db.workoutSessions.add({
    id: 'session',
    sessionTemplateId: null,
    programId: null,
    name: 'Live workout',
    programName: null,
    exerciseSnapshot: [
      {
        exerciseId: 'exercise',
        order: 0,
        targetSets: 3,
        targetRepRange: '8-10',
      },
    ],
    startedAt: 1,
    completedAt: null,
  })
})

describe('buildLiveCoachContext', () => {
  it('includes the active phone workout and produces a stable action hash', async () => {
    const first = await buildLiveCoachContext('session')
    const second = await buildLiveCoachContext('session')

    expect(first.context.activeWorkout?.name).toBe('Live workout')
    expect(first.context.activeWorkout?.exercises[0]).toMatchObject({
      exerciseId: 'exercise',
      exerciseName: 'Chest Press',
      targetSets: 3,
    })
    expect(first.stateHash).toHaveLength(64)
    expect(second.stateHash).toBe(first.stateHash)
    expect(first.context.actionStateHashes).toEqual(
      expect.objectContaining({
        active_workout: expect.stringMatching(/^[a-f0-9]{64}$/),
        one_time_workout: expect.stringMatching(/^[a-f0-9]{64}$/),
        program: expect.stringMatching(/^[a-f0-9]{64}$/),
        exercise_library: expect.stringMatching(/^[a-f0-9]{64}$/),
        ai_memory: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    )
    expect(second.context.actionStateHashes).toEqual(
      first.context.actionStateHashes,
    )
  })

  it('exposes versioned feedback without invalidating Coach action scopes', async () => {
    await db.workoutSessions.update('session', { completedAt: 2 })
    const before = await buildLiveCoachContext()

    await db.workoutSessions.update('session', {
      postWorkoutFeedback: {
        version: 2,
        performance: 1,
        sessionRpe: 0,
        painImpact: 'modified',
      },
    })
    const after = await buildLiveCoachContext()

    expect(after.context.recentWorkouts[0]).toMatchObject({
      id: 'session',
      sessionPlanned: null,
      sessionFeel: null,
      postWorkoutFeedback: {
        version: 2,
        performance: 1,
        sessionRpe: 0,
        painImpact: 'modified',
      },
    })
    expect(after.context.actionStateHashes).toEqual(
      before.context.actionStateHashes,
    )
    expect(after.stateHash).toBe(before.stateHash)
  })

  it('exposes pre-workout recovery, including zero and deliberate skip', async () => {
    const before = await buildLiveCoachContext('session')
    await db.workoutSessions.update('session', {
      preWorkoutCheckIn: {
        version: 1,
        perceivedRecovery: 0,
        recordedAt: 1,
      },
    })
    const active = await buildLiveCoachContext('session')

    expect(active.context.activeWorkout?.preWorkoutCheckIn).toEqual({
      version: 1,
      perceivedRecovery: 0,
      recordedAt: 1,
    })
    expect(active.context.actionStateHashes).toEqual(
      before.context.actionStateHashes,
    )
    expect(active.stateHash).not.toBe(before.stateHash)

    await db.workoutSessions.update('session', { completedAt: 2 })
    await db.workoutSessions.add({
      id: 'skipped-session',
      sessionTemplateId: null,
      programId: null,
      name: 'Skipped check-in workout',
      programName: null,
      exerciseSnapshot: [],
      startedAt: 3,
      completedAt: 4,
      preWorkoutCheckIn: {
        version: 1,
        perceivedRecovery: null,
        recordedAt: 3,
      },
    })
    const recent = await buildLiveCoachContext()

    expect(
      recent.context.recentWorkouts.find((row) => row.id === 'session')
        ?.preWorkoutCheckIn,
    ).toEqual({ version: 1, perceivedRecovery: 0, recordedAt: 1 })
    expect(
      recent.context.recentWorkouts.find(
        (row) => row.id === 'skipped-session',
      )?.preWorkoutCheckIn,
    ).toEqual({ version: 1, perceivedRecovery: null, recordedAt: 3 })
  })

  it('hashes active logged counts and done flags but ignores unrelated sets', async () => {
    await db.workoutSessions.add({
      id: 'other-session',
      sessionTemplateId: null,
      programId: null,
      name: 'Other workout',
      programName: null,
      exerciseSnapshot: [
        {
          exerciseId: 'exercise',
          order: 0,
          targetSets: 2,
          targetRepRange: '12-15',
        },
      ],
      startedAt: 0,
      completedAt: null,
    })
    const before = await buildLiveCoachContext('session')
    await db.loggedSets.add({
      id: 'other-set',
      workoutSessionId: 'other-session',
      exerciseId: 'exercise',
      setNumber: 1,
      weightLbs: 50,
      reps: 12,
      rpe: null,
      loggedAt: 2,
    })
    const afterUnrelatedSet = await buildLiveCoachContext('session')
    expect(afterUnrelatedSet.context.actionStateHashes.active_workout).toBe(
      before.context.actionStateHashes.active_workout,
    )

    await db.loggedSets.add({
      id: 'set',
      workoutSessionId: 'session',
      exerciseId: 'exercise',
      setNumber: 1,
      weightLbs: 100,
      reps: 8,
      rpe: null,
      loggedAt: 2,
    })
    const afterActiveSet = await buildLiveCoachContext('session')
    expect(afterActiveSet.context.actionStateHashes.active_workout).not.toBe(
      afterUnrelatedSet.context.actionStateHashes.active_workout,
    )

    await db.workoutSessions.update('session', {
      doneExerciseIds: ['exercise'],
    })
    const afterDone = await buildLiveCoachContext('session')

    expect(afterDone.context.activeWorkout?.exercises[0].sets).toHaveLength(1)
    expect(afterDone.stateHash).not.toBe(before.stateHash)
    expect(afterDone.context.actionStateHashes.active_workout).not.toBe(
      afterActiveSet.context.actionStateHashes.active_workout,
    )
    expect(afterDone.context.actionStateHashes.program).toBe(
      before.context.actionStateHashes.program,
    )
    expect(afterDone.context.actionStateHashes.one_time_workout).not.toBe(
      before.context.actionStateHashes.one_time_workout,
    )
  })

  it('invalidates an active plan when workout targets or roster change', async () => {
    await db.exercises.add({
      id: 'second-exercise',
      name: 'Cable Fly',
      primaryMuscle: 'chest',
      secondaryMuscles: [],
      notes: '',
      defaultRestSeconds: 60,
      isCustom: false,
      hiddenFromLibrary: false,
      createdAt: 2,
    })
    const before = await buildLiveCoachContext('session')

    await db.workoutSessions.update('session', {
      exerciseSnapshot: [
        {
          exerciseId: 'exercise',
          order: 0,
          targetSets: 4,
          targetRepRange: '6-8',
        },
      ],
    })
    const afterTargets = await buildLiveCoachContext('session')
    expect(afterTargets.context.actionStateHashes.active_workout).not.toBe(
      before.context.actionStateHashes.active_workout,
    )

    await db.workoutSessions.update('session', {
      exerciseSnapshot: [
        {
          exerciseId: 'exercise',
          order: 0,
          targetSets: 4,
          targetRepRange: '6-8',
        },
        {
          exerciseId: 'second-exercise',
          order: 1,
          targetSets: 3,
          targetRepRange: '10-12',
        },
      ],
    })
    const afterRoster = await buildLiveCoachContext('session')
    expect(afterRoster.context.actionStateHashes.active_workout).not.toBe(
      afterTargets.context.actionStateHashes.active_workout,
    )
  })

  it('canonicalizes done-marker ordering in the active hash', async () => {
    await db.exercises.add({
      id: 'second-exercise',
      name: 'Cable Fly',
      primaryMuscle: 'chest',
      secondaryMuscles: [],
      notes: '',
      defaultRestSeconds: 60,
      isCustom: false,
      hiddenFromLibrary: false,
      createdAt: 2,
    })
    await db.workoutSessions.update('session', {
      exerciseSnapshot: [
        {
          exerciseId: 'exercise',
          order: 0,
          targetSets: 3,
          targetRepRange: '8-10',
        },
        {
          exerciseId: 'second-exercise',
          order: 1,
          targetSets: 3,
          targetRepRange: '10-12',
        },
      ],
      doneExerciseIds: ['second-exercise', 'exercise'],
    })
    const first = await buildLiveCoachContext('session')

    await db.workoutSessions.update('session', {
      doneExerciseIds: ['exercise', 'second-exercise'],
    })
    const second = await buildLiveCoachContext('session')

    expect(second.context.actionStateHashes.active_workout).toBe(
      first.context.actionStateHashes.active_workout,
    )
  })

  it('does not expose paused AI memory content to Coach', async () => {
    await db.aiMemorySettings.add({
      id: 'default',
      currentContext: 'private context',
      paused: true,
      windowStartedAt: 1,
      fourMonthStartedAt: 1,
      createdAt: 1,
      updatedAt: 1,
    })
    await db.aiNotes.add({
      id: 'note',
      body: 'private note',
      createdAt: 1,
      updatedAt: 1,
    })
    await db.aiMemorySummaries.add({
      id: 'summary',
      periodType: 'two_week',
      periodStartAt: 1,
      periodEndAt: 2,
      bullets: ['private summary'],
      sourceSessionIds: [],
      sourceNoteIds: [],
      sourceSummaryIds: [],
      model: 'test',
      createdAt: 2,
      updatedAt: 2,
    })

    const live = await buildLiveCoachContext('session')
    expect(live.context.memory).toEqual({
      paused: true,
      recentNotes: [],
    })
    expect(live.context.athleteProfile).toBeNull()
    expect(JSON.stringify(live.context)).not.toContain('private')
    await db.aiMemorySettings.update('default', { paused: false })
    const { context } = await buildLiveCoachContext('session')
    expect(context.memory.recentNotes[0].body).toEqual('private note')
    expect(context.athleteProfile?.additionalDetails).toBe('private context')
    expect(context).not.toHaveProperty('latestBriefing')
    expect(context.memory).not.toHaveProperty('recentSummaries')
    expect(JSON.stringify(context)).not.toContain('private summary')
    expect(await db.aiMemorySummaries.count()).toBe(1)
  })

  it('only invalidates memory proposals when memory availability changes', async () => {
    const before = await buildLiveCoachContext('session')
    await db.aiNotes.add({
      id: 'another-note',
      body: 'Prefer short sessions.',
      createdAt: 2,
      updatedAt: 2,
    })
    const afterNote = await buildLiveCoachContext('session')
    expect(afterNote.context.actionStateHashes.ai_memory).toBe(
      before.context.actionStateHashes.ai_memory,
    )

    await db.aiMemorySettings.add({
      id: 'default',
      currentContext: '',
      paused: true,
      windowStartedAt: 1,
      fourMonthStartedAt: 1,
      createdAt: 1,
      updatedAt: 1,
    })
    const afterPause = await buildLiveCoachContext('session')
    expect(afterPause.context.actionStateHashes.ai_memory).not.toBe(
      afterNote.context.actionStateHashes.ai_memory,
    )
  })

  it('invalidates exercise-library plans only when exercise data changes', async () => {
    const before = await buildLiveCoachContext('session')

    await db.loggedSets.add({
      id: 'set-for-library-hash',
      workoutSessionId: 'session',
      exerciseId: 'exercise',
      setNumber: 1,
      weightLbs: 100,
      reps: 8,
      rpe: null,
      loggedAt: 2,
    })
    const afterSet = await buildLiveCoachContext('session')
    expect(afterSet.context.actionStateHashes.exercise_library).toBe(
      before.context.actionStateHashes.exercise_library,
    )

    await db.exercises.update('exercise', {
      notes: 'Use the neutral handles.',
    })
    const afterExerciseEdit = await buildLiveCoachContext('session')
    expect(afterExerciseEdit.context.actionStateHashes.exercise_library).not.toBe(
      afterSet.context.actionStateHashes.exercise_library,
    )
  })
})
