import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from './schema'
import { seedIfEmpty } from './seed'
import {
  createCustomExercise,
  updateExercise,
  type ExerciseInput,
} from './repositories/exercises'
import {
  addSessionTemplate,
  addTemplateExercise,
  createProgram,
  setProgramActive,
} from './repositories/programs'
import {
  appendExerciseToSession,
  logSet,
  recordPreWorkoutCheckIn,
  startSession,
  swapExerciseInSession,
} from './repositories/sessions'
import {
  buildExportPayload,
  importPayload,
  readLocalRestoreInfo,
  restoreSnapshotPayload,
} from './repositories/exportImport'
import {
  buildWeeklyTonnage,
  buildWeeklyVolumeDetailed,
  setVolumeForLoad,
  summarizeTonnage,
} from '../lib/analytics'
import {
  dumbbellCountFieldIsValid,
  resolveSetDumbbellCount,
} from '../lib/measurement'
import {
  DUMBBELL_COUNT_PAYLOAD_CASES,
  withCaseFields,
} from '../test/dumbbellCountPayloadCases'
import type {
  Exercise,
  ExerciseMeasurement,
  LoggedSet,
  SessionExerciseSnapshot,
} from './types'

const base: Omit<ExerciseInput, 'name'> = {
  primaryMuscle: 'biceps',
  secondaryMuscles: [],
  notes: '',
  defaultRestSeconds: 75,
  hiddenFromLibrary: false,
}

function create(name: string, measurement?: ExerciseMeasurement) {
  return createCustomExercise({ ...base, name, ...(measurement ? { measurement } : {}) })
}

async function edit(id: string, measurement: ExerciseMeasurement) {
  const current = (await db.exercises.get(id))!
  await updateExercise(id, {
    name: current.name,
    primaryMuscle: current.primaryMuscle,
    secondaryMuscles: current.secondaryMuscles,
    notes: current.notes,
    defaultRestSeconds: current.defaultRestSeconds,
    hiddenFromLibrary: current.hiddenFromLibrary,
    measurement,
  })
}

async function startProgramSession(exerciseIds: string[]): Promise<string> {
  const programId = await createProgram('P')
  const templateId = await addSessionTemplate(programId, 'S')
  for (const exerciseId of exerciseIds) {
    await addTemplateExercise({
      sessionTemplateId: templateId,
      exerciseId,
      targetSets: 3,
      targetRepRange: '8-12',
    })
  }
  await setProgramActive(programId)
  const template = await db.sessionTemplates.get(templateId)
  const program = await db.programs.get(programId)
  const sessionId = await startSession(template!, { ...program!, isActive: true })
  await recordPreWorkoutCheckIn(sessionId, 7)
  return sessionId
}

async function snapshotRow(sessionId: string, exerciseId: string) {
  return (await db.workoutSessions.get(sessionId))!.exerciseSnapshot.find(
    (row) => row.exerciseId === exerciseId,
  )
}

async function log(sessionId: string, exerciseId: string, weightLbs = 30) {
  const { id } = await logSet({ sessionId, exerciseId, weightLbs, reps: 10, rpe: null })
  return (await db.loggedSets.get(id))!
}

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()))
})

describe('exercise dumbbell count is stored only beside per dumbbell', () => {
  it('keeps a valid count, drops one beside any other unit, and rejects an invalid one', async () => {
    const single = await create('Goblet Squat', {
      loadConvention: 'per_dumbbell',
      dumbbellCount: 1,
    })
    expect((await db.exercises.get(single))?.measurement).toEqual({
      loadConvention: 'per_dumbbell',
      dumbbellCount: 1,
    })
    const total = await create('Cable Row', { loadConvention: 'total', dumbbellCount: 2 })
    expect((await db.exercises.get(total))?.measurement).toEqual({ loadConvention: 'total' })
    await expect(
      create('Bad', { loadConvention: 'per_dumbbell', dumbbellCount: 3 as unknown as 1 }),
    ).rejects.toThrow('Dumbbell count must be 1 or 2')

    await edit(single, { loadConvention: 'total' })
    expect((await db.exercises.get(single))?.measurement).toEqual({ loadConvention: 'total' })
    await edit(single, { loadConvention: 'per_dumbbell', dumbbellCount: 2 })
    expect((await db.exercises.get(single))?.measurement).toEqual({
      loadConvention: 'per_dumbbell',
      dumbbellCount: 2,
    })
    await edit(single, { loadConvention: 'unknown' })
    expect(await db.exercises.get(single)).not.toHaveProperty('measurement')
  })
})

describe('clearing a stock load convention', () => {
  it.each(['file', 'cloud'])('keeps the choice and history on %s restore', async (source) => {
    await seedIfEmpty()
    const curl = (await db.exercises.where('name').equals('Dumbbell Curl').first())!
    await edit(curl.id, { loadConvention: 'unknown' })
    const sessionId = await startProgramSession([curl.id])
    const set = await log(sessionId, curl.id, 30)
    const snapshot = await snapshotRow(sessionId, curl.id)
    expect(set.loadConvention).toBe('unknown')
    expect(snapshot?.loadConvention).toBe('unknown')

    const payload = await buildExportPayload()
    if (source === 'file') {
      await importPayload(JSON.stringify(payload))
    } else {
      const { state } = await readLocalRestoreInfo()
      await restoreSnapshotPayload(payload, { ...state, cloudUpdatedAt: 12345 })
      expect((await readLocalRestoreInfo()).state.pendingSince).toBeNull()
    }

    expect((await db.exercises.get(curl.id))?.measurement).toBeUndefined()
    expect(await snapshotRow(sessionId, curl.id)).toEqual(snapshot)
    const restored = (await db.loggedSets.get(set.id))!
    expect(restored).toEqual(set)
    expect(summarizeTonnage([restored]).tonnage).toBe(300)

    await edit(curl.id, { loadConvention: 'per_dumbbell', dumbbellCount: 1 })
    expect(await db.exercises.get(curl.id)).not.toHaveProperty('stockLoadCleared')
  })
})

describe('the dumbbell count is frozen wherever the convention is', () => {
  it('freezes it at session start, and a later edit does not reach the session or its sets', async () => {
    const pair = await create('Curl', { loadConvention: 'per_dumbbell', dumbbellCount: 2 })
    const uncounted = await create('Old Curl', { loadConvention: 'per_dumbbell' })
    const total = await create('Machine', { loadConvention: 'total' })
    const sessionId = await startProgramSession([pair, uncounted, total])

    expect(await snapshotRow(sessionId, pair)).toMatchObject({
      loadConvention: 'per_dumbbell',
      dumbbellCount: 2,
    })
    expect(await snapshotRow(sessionId, uncounted)).toMatchObject({
      loadConvention: 'per_dumbbell',
    })
    expect(await snapshotRow(sessionId, uncounted)).not.toHaveProperty('dumbbellCount')
    expect(await snapshotRow(sessionId, total)).not.toHaveProperty('dumbbellCount')

    // The exercise changes after the session started: the plan row wins.
    await edit(pair, { loadConvention: 'per_dumbbell', dumbbellCount: 1 })
    await edit(uncounted, { loadConvention: 'per_dumbbell', dumbbellCount: 2 })
    expect(await log(sessionId, pair)).toMatchObject({
      loadConvention: 'per_dumbbell',
      dumbbellCount: 2,
    })
    // The plan row supplies the convention, so the count comes from the plan
    // row too: the two sources are never mixed.
    expect(await log(sessionId, uncounted)).not.toHaveProperty('dumbbellCount')
    expect(await log(sessionId, total)).not.toHaveProperty('dumbbellCount')
  })

  it('freezes it for an exercise appended mid-session and for a set with no plan row', async () => {
    const single = await create('Goblet Squat', {
      loadConvention: 'per_dumbbell',
      dumbbellCount: 1,
    })
    const pair = await create('Fly', { loadConvention: 'per_dumbbell', dumbbellCount: 2 })
    const sessionId = await startSession(null, null)
    await recordPreWorkoutCheckIn(sessionId, 7)

    await appendExerciseToSession(sessionId, single)
    expect(await snapshotRow(sessionId, single)).toMatchObject({
      loadConvention: 'per_dumbbell',
      dumbbellCount: 1,
    })
    expect(await log(sessionId, single)).toMatchObject({ dumbbellCount: 1 })

    // No plan row at all: the exercise's current setting is the recording moment.
    expect(await snapshotRow(sessionId, pair)).toBeUndefined()
    expect(await log(sessionId, pair)).toMatchObject({
      loadConvention: 'per_dumbbell',
      dumbbellCount: 2,
    })
  })

  it('freezes the replacement count on a swap and never carries the old one over', async () => {
    const pair = await create('Curl', { loadConvention: 'per_dumbbell', dumbbellCount: 2 })
    const single = await create('Goblet Squat', {
      loadConvention: 'per_dumbbell',
      dumbbellCount: 1,
    })
    const total = await create('Machine', { loadConvention: 'total' })
    const other = await create('Other', { loadConvention: 'total' })

    // Unperformed: the row is replaced in place.
    const first = await startProgramSession([pair, other])
    await swapExerciseInSession(first, pair, total)
    const replaced = await snapshotRow(first, total)
    expect(replaced?.loadConvention).toBe('total')
    expect(replaced).not.toHaveProperty('dumbbellCount')
    await swapExerciseInSession(first, total, single)
    expect(await snapshotRow(first, single)).toMatchObject({
      loadConvention: 'per_dumbbell',
      dumbbellCount: 1,
    })

    // Performed: the original row keeps its count, the new row freezes its own.
    await db.workoutSessions.clear()
    const second = await startProgramSession([pair, other])
    await log(second, pair)
    await swapExerciseInSession(second, pair, single)
    expect(await snapshotRow(second, pair)).toMatchObject({ dumbbellCount: 2 })
    expect(await snapshotRow(second, single)).toMatchObject({
      loadConvention: 'per_dumbbell',
      dumbbellCount: 1,
    })
  })
})

function set(
  id: string,
  fields: Partial<LoggedSet> = {},
): LoggedSet {
  return {
    id,
    workoutSessionId: 's',
    exerciseId: 'curl',
    setNumber: 1,
    weightLbs: 30,
    reps: 10,
    rpe: null,
    loggedAt: new Date(2026, 10, 30, 18).getTime(),
    setKind: 'working',
    ...fields,
  }
}

describe('dumbbell volume', () => {
  it('multiplies by the recorded count and leaves an uncounted set out', () => {
    expect(setVolumeForLoad(30, 10, 'per_dumbbell', 2)).toBe(600)
    expect(setVolumeForLoad(30, 10, 'per_dumbbell', 1)).toBe(300)
    expect(setVolumeForLoad(30, 10, 'per_dumbbell')).toBeNull()
    expect(setVolumeForLoad(30, 10, 'per_dumbbell', 3 as unknown as 1)).toBeNull()
    // A count never changes how any other unit is read.
    expect(setVolumeForLoad(30, 10, 'total', 2)).toBe(300)
    expect(setVolumeForLoad(30, 10, 'machine_setting', 2)).toBeNull()
  })

  it('reads the count from the set, then its plan row, only when the set reads per dumbbell', () => {
    const counted: SessionExerciseSnapshot = {
      exerciseId: 'curl',
      order: 0,
      targetSets: 3,
      targetRepRange: '8-12',
      loadConvention: 'per_dumbbell',
      dumbbellCount: 2,
    }
    expect(
      resolveSetDumbbellCount({ loadConvention: 'per_dumbbell', dumbbellCount: 1 }, counted),
    ).toBe(1)
    expect(resolveSetDumbbellCount({ loadConvention: 'per_dumbbell' }, counted)).toBe(2)
    expect(resolveSetDumbbellCount({}, counted)).toBe(2)
    expect(resolveSetDumbbellCount({ loadConvention: 'per_dumbbell' })).toBeUndefined()
    expect(
      resolveSetDumbbellCount({ loadConvention: 'total', dumbbellCount: 2 }, counted),
    ).toBeUndefined()
    // A plan row's count only qualifies a per-dumbbell plan row.
    expect(
      resolveSetDumbbellCount(
        { loadConvention: 'per_dumbbell' },
        { ...counted, loadConvention: 'total' },
      ),
    ).toBeUndefined()
  })

  const sets = [
    set('pair', { loadConvention: 'per_dumbbell', dumbbellCount: 2 }),
    set('single', { exerciseId: 'tri', loadConvention: 'per_dumbbell', dumbbellCount: 1 }),
    set('none', { exerciseId: 'old', loadConvention: 'per_dumbbell' }),
    set('total', { exerciseId: 'press', weightLbs: 100, loadConvention: 'total' }),
  ]

  it('counts through summarizeTonnage, including a count frozen only on the plan row', () => {
    expect(summarizeTonnage(sets)).toEqual({
      tonnage: 600 + 300 + 1000,
      countedSets: 3,
      excludedSets: 1,
      assumedUnitSets: 0,
    })
    expect(
      summarizeTonnage(sets, [
        {
          exerciseId: 'old',
          order: 0,
          targetSets: 3,
          targetRepRange: '8-12',
          loadConvention: 'per_dumbbell',
          dumbbellCount: 2,
        },
      ]),
    ).toEqual({ tonnage: 600 + 300 + 600 + 1000, countedSets: 4, excludedSets: 0, assumedUnitSets: 0 })
  })

  it('counts through the weekly tonnage and per-muscle volume builders', () => {
    const exercise = (id: string, primaryMuscle: Exercise['primaryMuscle']): Exercise => ({
      id,
      name: id,
      primaryMuscle,
      secondaryMuscles: [],
      notes: '',
      defaultRestSeconds: 60,
      isCustom: true,
      hiddenFromLibrary: false,
      createdAt: 0,
    })
    const exercises = new Map([
      ['curl', exercise('curl', 'biceps')],
      ['tri', exercise('tri', 'triceps')],
      ['old', exercise('old', 'biceps')],
      ['press', exercise('press', 'chest')],
    ])
    const [week] = buildWeeklyTonnage(sets, exercises)
    expect(week).toMatchObject({ tonnage: 1900, countedSets: 3, excludedSets: 1 })
    const volume = buildWeeklyVolumeDetailed(sets, exercises)
    expect(volume.rows[0].values).toEqual({ biceps: 600, triceps: 300, chest: 1000 })
    expect(volume.excludedSetCount).toBe(1)
  })
})

describe('backup import validates the dumbbell count like the cloud does', () => {
  async function validPayload() {
    const curl = await create('Curl', { loadConvention: 'per_dumbbell' })
    const sessionId = await startSession(null, null)
    await recordPreWorkoutCheckIn(sessionId, 7)
    await appendExerciseToSession(sessionId, curl)
    await log(sessionId, curl)
    const payload = await buildExportPayload()
    await Promise.all(db.tables.map((table) => table.clear()))
    return payload
  }

  it('agrees with the shared rule for every shared case', () => {
    for (const testCase of DUMBBELL_COUNT_PAYLOAD_CASES) {
      if (testCase.target === 'exercise') continue
      const row = withCaseFields({}, testCase.fields)
      expect(dumbbellCountFieldIsValid(row), testCase.name).toBe(testCase.accepted)
    }
  })

  for (const testCase of DUMBBELL_COUNT_PAYLOAD_CASES) {
    it(`${testCase.accepted ? 'accepts' : 'rejects'} ${testCase.name}`, async () => {
      const payload = await validPayload()
      const data = payload.data as unknown as Record<string, Array<Record<string, unknown>>>
      if (testCase.target === 'exercise') {
        const row = data.exercises[0]
        row.measurement = withCaseFields(
          row.measurement as Record<string, unknown>,
          testCase.fields,
        )
      } else if (testCase.target === 'snapshot') {
        const session = data.workoutSessions[0]
        const rows = session.exerciseSnapshot as unknown as Array<Record<string, unknown>>
        rows[0] = withCaseFields(rows[0], testCase.fields)
      } else {
        data.loggedSets[0] = withCaseFields(data.loggedSets[0], testCase.fields)
      }
      const attempt = importPayload(JSON.stringify(payload))
      if (testCase.accepted) await expect(attempt).resolves.not.toThrow()
      else await expect(attempt).rejects.toThrow()
    })
  }
})
