import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from './schema'
import { SEED_EXERCISES, seedExerciseRows, seedIfEmpty } from './seed'
import {
  STOCK_LOAD_CONVENTIONS,
  hasStockLoadLabelChanges,
  stockLoadConventionToAssign,
  stockLoadLabelChanges,
  stockMeasurementToAssign,
  withStockLoadLabels,
} from './stockLoadConventions'
import {
  buildExportPayload,
  importPayload,
  readLocalRestoreInfo,
  restoreSnapshotPayload,
} from './repositories/exportImport'
import {
  appendExerciseToSession,
  endSession,
  getRecentSessionE1RMsForExercise,
  logSet,
  recordPreWorkoutCheckIn,
  startSession,
} from './repositories/sessions'
import { loadWorkoutSummary } from './repositories/workoutSummary'
import { advanceAuthEpoch, getLocalSyncState } from './repositories/syncState'
import { createProgram } from './repositories/programs'
import {
  assertCoachSnapshotBase,
  prepareCloudSnapshotRestore,
  recoverCloudSnapshot,
  restoreCloudSnapshot,
  syncCloudSnapshotNow,
} from '../lib/cloud'
import { normalizedExerciseName } from '../lib/exerciseName'
import { summarizeTonnage } from '../lib/analytics'
import type {
  Exercise,
  LocalSyncState,
  LoggedSet,
  SessionExerciseSnapshot,
  WorkoutSession,
} from './types'

const PER_DUMBBELL = [
  'Dumbbell Bench Press',
  'Incline Dumbbell Press',
  'Decline Dumbbell Press',
  'Single-Arm Dumbbell Row',
  'Seated Dumbbell Press',
  'Arnold Press',
  'Dumbbell Lateral Raise',
  'Dumbbell Rear Delt Fly',
  'Front Raise (Dumbbell)',
  'Dumbbell Curl',
  'Hammer Curl',
  'Incline Dumbbell Curl',
  'Concentration Curl',
  'Overhead Tricep Extension (Dumbbell)',
  'Dumbbell Shrug',
]
// The user's decision: every stock dumbbell exercise counts two dumbbells
// (Single-Arm Dumbbell Row and Concentration Curl log reps per arm, so they are
// two as well), except the one held in both hands.
const SINGLE_DUMBBELL = new Set(['Overhead Tricep Extension (Dumbbell)'])
function expectedDumbbellCount(name: string): 1 | 2 {
  return SINGLE_DUMBBELL.has(name) ? 1 : 2
}
const BARBELL_TOTAL = [
  'Barbell Bench Press',
  'Incline Barbell Bench Press',
  'Barbell Row',
  'Pendlay Row',
  'T-Bar Row',
  'Overhead Press (Barbell)',
  'Barbell Curl',
  'Close-Grip Bench Press',
  'Wrist Curl (Barbell)',
  'Reverse Wrist Curl (Barbell)',
  'Barbell Back Squat',
  'Front Squat',
  'Good Morning',
  'Hip Thrust (Barbell)',
  'Sumo Deadlift',
  'Barbell Shrug',
]
const MACHINE_OR_CABLE_TOTAL = [
  'Machine Chest Press',
  'Cable Fly',
  'Pec Deck',
  'Lat Pulldown',
  'Neutral-Grip Lat Pulldown',
  'Seated Cable Row',
  'Chest-Supported Row (Machine)',
  'Straight-Arm Pulldown',
  'Machine Shoulder Press',
  'Cable Lateral Raise',
  'Machine Lateral Raise',
  'Reverse Pec Deck',
  'Cable Face Pull',
  'Cable Curl',
  'Cable Tricep Pushdown',
  'Rope Pushdown',
  'Overhead Tricep Extension (Rope)',
  'Single-Arm Reverse Pushdown',
  'Leg Press',
  'Hack Squat (Machine)',
  'Leg Extension',
  'Seated Leg Curl',
  'Lying Leg Curl',
  'Cable Glute Kickback',
  'Standing Calf Raise',
  'Seated Calf Raise',
  'Leg Press Calf Raise',
  'Cable Crunch',
  'Machine Crunch',
]
const UNSET = [
  'Preacher Curl',
  'Skull Crusher',
  'Bulgarian Split Squat',
  'Walking Lunge',
  'Romanian Deadlift',
  'Stiff-Leg Deadlift',
  'Weighted Decline Sit-Up',
]

function stock(id: string, name: string, extra: Partial<Exercise> = {}): Exercise {
  return {
    id,
    name,
    primaryMuscle: 'chest',
    secondaryMuscles: [],
    notes: '',
    defaultRestSeconds: 90,
    isCustom: false,
    hiddenFromLibrary: false,
    createdAt: 1,
    normalizedName: normalizedExerciseName(name),
    ...extra,
  }
}

// A session as the oldest builds wrote it: snapshot rows with no frozen unit
// and none of the later optional fields.
function legacySession(
  id: string,
  snapshot: Partial<SessionExerciseSnapshot>[],
  completedAt: number | null = 2000,
): WorkoutSession {
  return {
    id,
    sessionTemplateId: null,
    programId: null,
    name: 'Freestyle',
    programName: null,
    exerciseSnapshot: snapshot.map((row, order) => ({
      order,
      targetSets: 3,
      targetRepRange: '8-12',
      exerciseId: '',
      ...row,
    })),
    startedAt: 1000,
    completedAt,
  }
}

// A set as the oldest builds wrote it: no setKind, no loadConvention.
function legacySet(
  id: string,
  workoutSessionId: string,
  exerciseId: string,
  extra: Partial<LoggedSet> = {},
): LoggedSet {
  return {
    id,
    workoutSessionId,
    exerciseId,
    setNumber: 1,
    weightLbs: 135,
    reps: 5,
    rpe: null,
    loggedAt: 1500,
    ...extra,
  }
}

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()))
})

describe('stock load convention table', () => {
  it('classifies every seed exercise exactly once and nothing else', () => {
    const seedNames = SEED_EXERCISES.map((row) => row.name)
    expect(seedNames).toHaveLength(67)
    const grouped = [
      ...PER_DUMBBELL,
      ...BARBELL_TOTAL,
      ...MACHINE_OR_CABLE_TOTAL,
      ...UNSET,
    ]
    expect(new Set(grouped).size).toBe(grouped.length)
    expect([...grouped].sort()).toEqual([...seedNames].sort())
    // The table itself must cover exactly the seed, so adding a seed exercise
    // without classifying it fails here.
    expect(Object.keys(STOCK_LOAD_CONVENTIONS).sort()).toEqual(
      [...seedNames].sort(),
    )
  })

  it('reads a dumbbell number as one dumbbell, with its dumbbell count', () => {
    for (const name of PER_DUMBBELL) {
      expect(STOCK_LOAD_CONVENTIONS[name], name).toEqual({
        loadConvention: 'per_dumbbell',
        dumbbellCount: expectedDumbbellCount(name),
      })
    }
  })

  it('gives every per-dumbbell entry a count of 1 or 2, and no other entry a count', () => {
    // Read from the table itself, so a dumbbell entry added without a count
    // fails here even if it is missing from the lists above.
    for (const [name, entry] of Object.entries(STOCK_LOAD_CONVENTIONS)) {
      if (entry === null) continue
      const raw = entry as { loadConvention: string; dumbbellCount?: unknown }
      if (raw.loadConvention === 'per_dumbbell') {
        expect([1, 2], name).toContain(raw.dumbbellCount)
        expect(Object.keys(raw).sort(), name).toEqual(['dumbbellCount', 'loadConvention'])
      } else {
        expect(raw, name).toEqual({ loadConvention: 'total' })
      }
    }
  })

  it('reads a barbell number as the total', () => {
    for (const name of BARBELL_TOTAL) {
      expect(STOCK_LOAD_CONVENTIONS[name], name).toEqual({ loadConvention: 'total' })
    }
  })

  it('reads a machine or cable number as the stack total', () => {
    for (const name of MACHINE_OR_CABLE_TOTAL) {
      expect(STOCK_LOAD_CONVENTIONS[name], name).toEqual({ loadConvention: 'total' })
    }
  })

  it('leaves exercises whose implement the name does not settle unset', () => {
    for (const name of UNSET) {
      expect(STOCK_LOAD_CONVENTIONS[name], name).toBeNull()
    }
  })
})

describe('fresh install seed', () => {
  it('builds rows with the assigned unit and none where it is unset', () => {
    const rows = seedExerciseRows(5)
    const byName = new Map(rows.map((row) => [row.name, row]))
    expect(byName.get('Barbell Bench Press')?.measurement).toEqual({
      loadConvention: 'total',
    })
    expect(byName.get('Dumbbell Curl')?.measurement).toEqual({
      loadConvention: 'per_dumbbell',
      dumbbellCount: 2,
    })
    expect(
      byName.get('Overhead Tricep Extension (Dumbbell)')?.measurement,
    ).toEqual({ loadConvention: 'per_dumbbell', dumbbellCount: 1 })
    expect(byName.get('Preacher Curl')).not.toHaveProperty('measurement')
  })

  it('writes the unit into a brand-new library', async () => {
    await seedIfEmpty()
    const rows = await db.exercises.toArray()
    expect(rows).toHaveLength(67)
    for (const row of rows) {
      const expected = STOCK_LOAD_CONVENTIONS[row.name]
      if (expected === null) expect(row.measurement, row.name).toBeUndefined()
      else expect(row.measurement, row.name).toEqual(expected)
    }
  })
})

describe('stockLoadConventionToAssign', () => {
  it('labels an untouched stock row with no unit', () => {
    expect(stockLoadConventionToAssign(stock('a', 'Barbell Row'))).toBe('total')
    expect(stockLoadConventionToAssign(stock('a', 'Hammer Curl'))).toBe(
      'per_dumbbell',
    )
  })

  it('labels a stock row whose recorded unit is unknown', () => {
    expect(
      stockLoadConventionToAssign(
        stock('a', 'Barbell Row', { measurement: { loadConvention: 'unknown' } }),
      ),
    ).toBe('total')
  })

  it('matches the stock name regardless of case and spacing', () => {
    expect(stockLoadConventionToAssign(stock('a', '  barbell   ROW '))).toBe(
      'total',
    )
  })

  it('leaves a custom, renamed, user-configured or unset row alone', () => {
    expect(
      stockLoadConventionToAssign(stock('a', 'Barbell Row', { isCustom: true })),
    ).toBeNull()
    expect(stockLoadConventionToAssign(stock('a', 'Barbell Row (2)'))).toBeNull()
    expect(stockLoadConventionToAssign(stock('a', 'My Row'))).toBeNull()
    expect(
      stockLoadConventionToAssign(
        stock('a', 'Barbell Row', {
          measurement: { loadConvention: 'machine_setting' },
        }),
      ),
    ).toBeNull()
    expect(
      stockLoadConventionToAssign(
        stock('a', 'Dumbbell Curl', { measurement: { loadConvention: 'total' } }),
      ),
    ).toBeNull()
    expect(stockLoadConventionToAssign(stock('a', 'Preacher Curl'))).toBeNull()
  })

  it('skips malformed rows instead of throwing', () => {
    for (const row of [
      null,
      undefined,
      42,
      'Barbell Row',
      [],
      { id: 'a', name: 'Barbell Row' },
      { id: 'a', name: 7, isCustom: false },
      { name: 'Barbell Row', isCustom: false },
      { ...stock('a', 'Barbell Row'), measurement: null },
      { ...stock('a', 'Barbell Row'), measurement: 'total' },
      { ...stock('a', 'Barbell Row'), measurement: { loadConvention: 'kg' } },
      {
        ...stock('a', 'Barbell Row'),
        measurement: { loadConvention: 'unknown', extra: 1 },
      },
    ]) {
      expect(stockLoadConventionToAssign(row)).toBeNull()
    }
  })
})

describe('stockMeasurementToAssign', () => {
  it('assigns unit and count together to an untouched stock dumbbell row', () => {
    expect(stockMeasurementToAssign(stock('a', 'Hammer Curl'))).toEqual({
      measurement: { loadConvention: 'per_dumbbell', dumbbellCount: 2 },
      relabelUnknown: true,
    })
    expect(
      stockMeasurementToAssign(
        stock('a', 'Overhead Tricep Extension (Dumbbell)', {
          measurement: { loadConvention: 'unknown' },
        }),
      ),
    ).toEqual({
      measurement: { loadConvention: 'per_dumbbell', dumbbellCount: 1 },
      relabelUnknown: true,
    })
    expect(stockMeasurementToAssign(stock('a', 'Barbell Row'))).toEqual({
      measurement: { loadConvention: 'total' },
      relabelUnknown: true,
    })
  })

  it('fills in only the count for a stock dumbbell row already per dumbbell', () => {
    expect(
      stockMeasurementToAssign(
        stock('a', 'Dumbbell Curl', { measurement: { loadConvention: 'per_dumbbell' } }),
      ),
    ).toEqual({
      measurement: { loadConvention: 'per_dumbbell', dumbbellCount: 2 },
      relabelUnknown: false,
    })
    // Not untouched, so the older single-convention helper still says no.
    expect(
      stockLoadConventionToAssign(
        stock('a', 'Dumbbell Curl', { measurement: { loadConvention: 'per_dumbbell' } }),
      ),
    ).toBeNull()
  })

  it('leaves custom, renamed, counted and differently configured rows alone', () => {
    for (const row of [
      stock('a', 'Dumbbell Curl', {
        isCustom: true,
        measurement: { loadConvention: 'per_dumbbell' },
      }),
      stock('a', 'My Curl', { measurement: { loadConvention: 'per_dumbbell' } }),
      stock('a', 'Dumbbell Curl (2)', { measurement: { loadConvention: 'per_dumbbell' } }),
      stock('a', 'Dumbbell Curl', {
        measurement: { loadConvention: 'per_dumbbell', dumbbellCount: 1 },
      }),
      stock('a', 'Dumbbell Curl', {
        measurement: { loadConvention: 'per_dumbbell', dumbbellCount: 2 },
      }),
      stock('a', 'Dumbbell Curl', { measurement: { loadConvention: 'total' } }),
      stock('a', 'Dumbbell Curl', { measurement: { loadConvention: 'machine_setting' } }),
      // A barbell exercise the user set to per dumbbell has no stock count.
      stock('a', 'Barbell Row', { measurement: { loadConvention: 'per_dumbbell' } }),
      stock('a', 'Preacher Curl', { measurement: { loadConvention: 'per_dumbbell' } }),
    ]) {
      expect(stockMeasurementToAssign(row), JSON.stringify(row)).toBeNull()
    }
  })

  it('skips malformed measurement blocks instead of throwing', () => {
    for (const measurement of [
      { loadConvention: 'per_dumbbell', dumbbellCount: 3 },
      { loadConvention: 'per_dumbbell', dumbbellCount: null },
      { loadConvention: 'per_dumbbell', extra: 1 },
      { loadConvention: 'unknown', dumbbellCount: 2 },
      { dumbbellCount: 2 },
      {},
    ]) {
      expect(
        stockMeasurementToAssign({ ...stock('a', 'Dumbbell Curl'), measurement }),
        JSON.stringify(measurement),
      ).toBeNull()
    }
  })
})

describe('stockLoadLabelChanges', () => {
  const bench = stock('bench', 'Barbell Bench Press')

  function setChange(
    set: LoggedSet,
    sessions: WorkoutSession[],
  ): LoggedSet | undefined {
    return stockLoadLabelChanges({ exercises: [bench], sessions, sets: [set] })
      .sets[0]
  }

  it('relabels a set with no unit anywhere', () => {
    const session = legacySession('s', [{ exerciseId: 'bench' }])
    expect(setChange(legacySet('x', 's', 'bench'), [session])).toEqual({
      ...legacySet('x', 's', 'bench'),
      loadConvention: 'total',
    })
  })

  it('keeps a set that recorded its own unit', () => {
    const session = legacySession('s', [{ exerciseId: 'bench' }])
    expect(
      setChange(
        legacySet('x', 's', 'bench', { loadConvention: 'per_dumbbell' }),
        [session],
      ),
    ).toBeUndefined()
    expect(
      setChange(legacySet('x', 's', 'bench', { loadConvention: 'total' }), [session]),
    ).toBeUndefined()
  })

  it('keeps a set that inherits a recorded unit from its session snapshot', () => {
    const session = legacySession('s', [
      { exerciseId: 'bench', loadConvention: 'per_dumbbell' },
    ])
    expect(setChange(legacySet('x', 's', 'bench'), [session])).toBeUndefined()
  })

  it('relabels an explicit unknown set even under a recorded snapshot', () => {
    // A set's own frozen value wins over its snapshot when it is read, so an
    // explicit `unknown` reads as unknown whatever the snapshot recorded.
    const session = legacySession('s', [
      { exerciseId: 'bench', loadConvention: 'machine_setting' },
    ])
    expect(
      setChange(legacySet('x', 's', 'bench', { loadConvention: 'unknown' }), [
        session,
      ])?.loadConvention,
    ).toBe('total')
  })

  it('relabels an explicit unknown set under an unknown snapshot', () => {
    const session = legacySession('s', [
      { exerciseId: 'bench', loadConvention: 'unknown' },
    ])
    expect(
      setChange(legacySet('x', 's', 'bench', { loadConvention: 'unknown' }), [
        session,
      ])?.loadConvention,
    ).toBe('total')
  })

  it('relabels a set whose session has no snapshot row for it', () => {
    const noRow = legacySession('s', [])
    expect(setChange(legacySet('x', 's', 'bench'), [noRow])?.loadConvention).toBe(
      'total',
    )
    const noSnapshot = {
      ...legacySession('s', []),
      exerciseSnapshot: undefined,
    } as unknown as WorkoutSession
    expect(
      setChange(legacySet('x', 's', 'bench'), [noSnapshot])?.loadConvention,
    ).toBe('total')
  })

  it('skips a set whose session no longer exists', () => {
    expect(setChange(legacySet('x', 'gone', 'bench'), [])).toBeUndefined()
  })

  it('skips a set holding an unrecognised unit', () => {
    const session = legacySession('s', [{ exerciseId: 'bench' }])
    expect(
      setChange(
        { ...legacySet('x', 's', 'bench'), loadConvention: 'kg' } as unknown as LoggedSet,
        [session],
      ),
    ).toBeUndefined()
  })

  it('decides sets from the original snapshot, not the rewritten one', () => {
    // The snapshot row is relabelled to `total` in the same pass; the set must
    // still be judged as reading `unknown` and be relabelled itself.
    const session = legacySession('s', [{ exerciseId: 'bench' }])
    const changes = stockLoadLabelChanges({
      exercises: [bench],
      sessions: [session],
      sets: [legacySet('x', 's', 'bench')],
    })
    expect(changes.sessions[0].exerciseSnapshot[0].loadConvention).toBe('total')
    expect(changes.sets[0].loadConvention).toBe('total')
  })

  it('relabels only unknown snapshot rows of labelled exercises', () => {
    const session = legacySession('s', [
      { exerciseId: 'bench' },
      { exerciseId: 'other' },
    ])
    const recorded = legacySession('r', [
      { exerciseId: 'bench', loadConvention: 'per_dumbbell' },
    ])
    const explicitUnknown = legacySession('u', [
      { exerciseId: 'bench', loadConvention: 'unknown' },
    ])
    const changes = stockLoadLabelChanges({
      exercises: [bench],
      sessions: [session, recorded, explicitUnknown],
      sets: [],
    })
    expect(changes.sessions.map((row) => row.id)).toEqual(['s', 'u'])
    const [first, third] = changes.sessions
    expect(first).toEqual({
      ...session,
      exerciseSnapshot: [
        { ...session.exerciseSnapshot[0], loadConvention: 'total' },
        session.exerciseSnapshot[1],
      ],
    })
    expect(first.exerciseSnapshot[1]).toBe(session.exerciseSnapshot[1])
    expect(third.exerciseSnapshot[0].loadConvention).toBe('total')
  })

  it('touches no history of a custom, renamed or configured exercise', () => {
    const exercises = [
      stock('custom', 'Barbell Bench Press', { isCustom: true }),
      stock('renamed', 'My Bench'),
      stock('configured', 'Lat Pulldown', {
        measurement: { loadConvention: 'machine_setting' },
      }),
    ]
    const session = legacySession('s', [
      { exerciseId: 'custom' },
      { exerciseId: 'renamed' },
      { exerciseId: 'configured' },
    ])
    const changes = stockLoadLabelChanges({
      exercises,
      sessions: [session],
      sets: exercises.map((row) => legacySet(`set-${row.id}`, 's', row.id)),
    })
    expect(hasStockLoadLabelChanges(changes)).toBe(false)
  })

  it('changes only the one field on each row', () => {
    const session = legacySession('s', [{ exerciseId: 'bench' }])
    const set = legacySet('x', 's', 'bench', { setKind: 'warmup', rpe: 8 })
    const changes = stockLoadLabelChanges({
      exercises: [bench],
      sessions: [session],
      sets: [set],
    })
    expect(changes.exercises).toEqual([
      { ...bench, measurement: { loadConvention: 'total' } },
    ])
    expect(changes.sets).toEqual([{ ...set, loadConvention: 'total' }])
  })

  it('is idempotent', () => {
    const exercises = [bench, stock('curl', 'Dumbbell Curl')]
    const sessions = [
      legacySession('s', [{ exerciseId: 'bench' }, { exerciseId: 'curl' }]),
    ]
    const sets = [legacySet('a', 's', 'bench'), legacySet('b', 's', 'curl')]
    const once = stockLoadLabelChanges({ exercises, sessions, sets })
    expect(once.exercises).toHaveLength(2)
    expect(once.sessions).toHaveLength(1)
    expect(once.sets).toHaveLength(2)
    const apply = <T extends { id: string }>(rows: T[], changed: T[]) =>
      rows.map((row) => changed.find((item) => item.id === row.id) ?? row)
    const twice = stockLoadLabelChanges({
      exercises: apply(exercises, once.exercises),
      sessions: apply(sessions, once.sessions),
      sets: apply(sets, once.sets),
    })
    expect(hasStockLoadLabelChanges(twice)).toBe(false)
  })

  it('skips malformed rows instead of throwing', () => {
    const garbage = [null, 1, 'x', [], {}] as unknown[]
    const sessions = [
      ...garbage,
      { id: 's1', exerciseSnapshot: null },
      { id: 's2', exerciseSnapshot: 'nope' },
      { id: 's3', exerciseSnapshot: [null, 4, { exerciseId: 5 }, { order: 0 }] },
      { exerciseSnapshot: [{ exerciseId: 'bench' }] },
    ] as unknown as WorkoutSession[]
    const sets = [
      ...garbage,
      { id: 'n1', exerciseId: 'bench' },
      { id: 7, exerciseId: 'bench', workoutSessionId: 's1' },
      { exerciseId: 'bench', workoutSessionId: 's1' },
    ] as unknown as LoggedSet[]
    const changes = stockLoadLabelChanges({
      exercises: [...garbage, bench] as unknown as Exercise[],
      sessions,
      sets,
    })
    expect(changes.exercises.map((row) => row.id)).toEqual(['bench'])
    expect(changes.sessions).toEqual([])
    expect(changes.sets).toEqual([])
    expect(() =>
      stockLoadLabelChanges({
        exercises: null as unknown as Exercise[],
        sessions: undefined as unknown as WorkoutSession[],
        sets: {} as unknown as LoggedSet[],
      }),
    ).not.toThrow()
  })
})

describe('stockLoadLabelChanges with dumbbell counts', () => {
  it('labels an untouched dumbbell exercise and its unknown history with unit and count', () => {
    const curl = stock('curl', 'Dumbbell Curl')
    const tri = stock('tri', 'Overhead Tricep Extension (Dumbbell)')
    const session = legacySession('s', [{ exerciseId: 'curl' }, { exerciseId: 'tri' }])
    const sets = [
      legacySet('a', 's', 'curl', { weightLbs: 30 }),
      legacySet('b', 's', 'tri', { weightLbs: 50 }),
    ]
    const changes = stockLoadLabelChanges({
      exercises: [curl, tri],
      sessions: [session],
      sets,
    })
    expect(changes.exercises).toEqual([
      { ...curl, measurement: { loadConvention: 'per_dumbbell', dumbbellCount: 2 } },
      { ...tri, measurement: { loadConvention: 'per_dumbbell', dumbbellCount: 1 } },
    ])
    expect(changes.sessions[0].exerciseSnapshot).toEqual([
      {
        ...session.exerciseSnapshot[0],
        loadConvention: 'per_dumbbell',
        dumbbellCount: 2,
      },
      {
        ...session.exerciseSnapshot[1],
        loadConvention: 'per_dumbbell',
        dumbbellCount: 1,
      },
    ])
    expect(changes.sets).toEqual([
      { ...sets[0], loadConvention: 'per_dumbbell', dumbbellCount: 2 },
      { ...sets[1], loadConvention: 'per_dumbbell', dumbbellCount: 1 },
    ])
  })

  it('fills the count into an already per-dumbbell stock exercise and its uncounted per-dumbbell history', () => {
    const curl = stock('curl', 'Hammer Curl', {
      measurement: { loadConvention: 'per_dumbbell' },
    })
    const perDumbbell = legacySession('pd', [
      { exerciseId: 'curl', loadConvention: 'per_dumbbell' },
    ])
    const counted = legacySession('counted', [
      { exerciseId: 'curl', loadConvention: 'per_dumbbell', dumbbellCount: 1 },
    ])
    const unlabelled = legacySession('none', [{ exerciseId: 'curl' }])
    const other = legacySession('other', [
      { exerciseId: 'curl', loadConvention: 'total' },
    ])
    const sets = [
      // Own per_dumbbell, plan row per_dumbbell with no count: gains the count.
      legacySet('own', 'pd', 'curl', { loadConvention: 'per_dumbbell' }),
      // Reads per_dumbbell only through its plan row: gains it through the row.
      legacySet('inherits', 'pd', 'curl', { setNumber: 2 }),
      // Own per_dumbbell, plan row already counted: already resolves a count.
      legacySet('resolved', 'counted', 'curl', { loadConvention: 'per_dumbbell' }),
      // Already counted itself.
      legacySet('own-count', 'none', 'curl', {
        loadConvention: 'per_dumbbell',
        dumbbellCount: 1,
      }),
      // Own per_dumbbell under an unlabelled plan row: gains the count.
      legacySet('own-under-none', 'none', 'curl', {
        setNumber: 2,
        loadConvention: 'per_dumbbell',
      }),
      // Unknown history of an exercise the user already labelled is not relabelled.
      legacySet('unknown', 'none', 'curl', { setNumber: 3 }),
      legacySet('explicit-unknown', 'none', 'curl', {
        setNumber: 4,
        loadConvention: 'unknown',
      }),
      // Recorded another way: untouched.
      legacySet('total', 'other', 'curl', { loadConvention: 'total' }),
      legacySet('machine', 'other', 'curl', {
        setNumber: 2,
        loadConvention: 'machine_setting',
      }),
    ]
    const changes = stockLoadLabelChanges({
      exercises: [curl],
      sessions: [perDumbbell, counted, unlabelled, other],
      sets,
    })
    expect(changes.exercises).toEqual([
      { ...curl, measurement: { loadConvention: 'per_dumbbell', dumbbellCount: 2 } },
    ])
    expect(changes.sessions).toEqual([
      {
        ...perDumbbell,
        exerciseSnapshot: [
          { ...perDumbbell.exerciseSnapshot[0], dumbbellCount: 2 },
        ],
      },
    ])
    const byId = new Map(sets.map((set) => [set.id, set]))
    expect(changes.sets).toEqual([
      { ...byId.get('own'), dumbbellCount: 2 },
      { ...byId.get('own-under-none'), dumbbellCount: 2 },
    ])
  })

  it('leaves a custom, renamed or differently configured dumbbell exercise alone', () => {
    const exercises = [
      stock('custom', 'Dumbbell Curl', {
        isCustom: true,
        measurement: { loadConvention: 'per_dumbbell' },
      }),
      stock('renamed', 'My Curl', { measurement: { loadConvention: 'per_dumbbell' } }),
      stock('configured', 'Hammer Curl', {
        measurement: { loadConvention: 'machine_setting' },
      }),
      stock('counted', 'Arnold Press', {
        measurement: { loadConvention: 'per_dumbbell', dumbbellCount: 1 },
      }),
    ]
    const session = legacySession(
      's',
      exercises.map((row) => ({ exerciseId: row.id, loadConvention: 'per_dumbbell' })),
    )
    const changes = stockLoadLabelChanges({
      exercises,
      sessions: [session],
      sets: exercises.map((row) =>
        legacySet(`set-${row.id}`, 's', row.id, { loadConvention: 'per_dumbbell' }),
      ),
    })
    expect(hasStockLoadLabelChanges(changes)).toBe(false)
  })

  it('never changes a row that already holds a count, even a malformed one', () => {
    const curl = stock('curl', 'Dumbbell Curl')
    const session = legacySession('s', [
      { exerciseId: 'curl', dumbbellCount: 3 as unknown as 1 },
    ])
    const set = {
      ...legacySet('a', 's', 'curl'),
      dumbbellCount: 'two',
    } as unknown as LoggedSet
    const changes = stockLoadLabelChanges({
      exercises: [curl],
      sessions: [session],
      sets: [set],
    })
    expect(changes.exercises).toHaveLength(1)
    expect(changes.sessions).toEqual([])
    expect(changes.sets).toEqual([])
  })

  it('is idempotent across both cases', () => {
    const exercises = [
      stock('curl', 'Dumbbell Curl'),
      stock('hammer', 'Hammer Curl', { measurement: { loadConvention: 'per_dumbbell' } }),
    ]
    const sessions = [
      legacySession('s', [
        { exerciseId: 'curl' },
        { exerciseId: 'hammer', loadConvention: 'per_dumbbell' },
      ]),
    ]
    const sets = [
      legacySet('a', 's', 'curl'),
      legacySet('b', 's', 'hammer', { loadConvention: 'per_dumbbell' }),
      legacySet('c', 's', 'hammer', { setNumber: 2 }),
    ]
    const once = withStockLoadLabels({ exercises, sessions, sets })
    expect(once.changes.exercises).toHaveLength(2)
    expect(once.changes.sessions).toHaveLength(1)
    expect(once.changes.sets.map((row) => row.id)).toEqual(['a', 'b'])
    const twice = stockLoadLabelChanges({
      exercises: once.exercises,
      sessions: once.sessions,
      sets: once.sets,
    })
    expect(hasStockLoadLabelChanges(twice)).toBe(false)
    // Every dumbbell set now counts toward volume.
    expect(summarizeTonnage(once.sets, once.sessions[0].exerciseSnapshot)).toEqual({
      tonnage: 135 * 5 * 2 * 3,
      countedSets: 3,
      excludedSets: 0,
      assumedUnitSets: 0,
    })
  })

  it('skips malformed snapshot rows and sets of a dumbbell exercise', () => {
    const hammer = stock('hammer', 'Hammer Curl', {
      measurement: { loadConvention: 'per_dumbbell' },
    })
    const sessions = [
      { id: 's1', exerciseSnapshot: [null, { exerciseId: 'hammer' }, 'x'] },
      { id: 's2', exerciseSnapshot: [{ exerciseId: 'hammer', loadConvention: 'kg' }] },
    ] as unknown as WorkoutSession[]
    const sets = [
      { id: 'x1', exerciseId: 'hammer', workoutSessionId: 's1', loadConvention: 'kg' },
      { id: 'x2', exerciseId: 'hammer', workoutSessionId: 'gone', loadConvention: 'per_dumbbell' },
      { id: 'x3', exerciseId: 'hammer', loadConvention: 'per_dumbbell' },
    ] as unknown as LoggedSet[]
    const changes = stockLoadLabelChanges({ exercises: [hammer], sessions, sets })
    expect(changes.exercises).toHaveLength(1)
    expect(changes.sessions).toEqual([])
    expect(changes.sets).toEqual([])
  })
})

// A database exactly as version 8 left it.
async function createLegacyDatabase(populate: (legacy: Dexie) => Promise<void>, version = 8) {
  db.close()
  await Dexie.delete('workoutTracker')
  const legacy = new Dexie('workoutTracker')
  legacy.version(version).stores({
    exercises: 'id, name, &normalizedName, primaryMuscle, isCustom',
    programs: 'id, isActive, archivedAt',
    sessionTemplates: 'id, programId, [programId+order]',
    templateExercises:
      'id, sessionTemplateId, exerciseId, [sessionTemplateId+order]',
    workoutSessions: 'id, sessionTemplateId, programId, startedAt, completedAt',
    loggedSets:
      'id, workoutSessionId, exerciseId, [exerciseId+loggedAt], [workoutSessionId+exerciseId+setNumber]',
    recommendations: 'id, createdAt',
    aiMemorySettings: 'id',
    aiNotes: 'id, createdAt',
    aiMemorySummaries:
      'id, periodType, periodStartAt, periodEndAt, [periodType+periodStartAt]',
    dailyBriefings: 'briefingDate, createdAt',
    chatActionReceipts: 'proposalId, appliedAt',
    syncState: 'id',
  })
  await legacy.open()
  await populate(legacy)
  legacy.close()
}

const SYNCED_STATE: LocalSyncState = {
  id: 'local',
  localRevision: 5,
  syncedRevision: 5,
  pendingSince: null,
  lastMutationAt: 900,
  lastSyncedAt: 950,
  lastSyncedCloudUpdatedAt: 940,
  lastSyncError: null,
  failedAttempts: 0,
  datasetEpoch: 2,
  authEpoch: 3,
  nextAutoAttemptAt: null,
}

describe('version 8 and 9 to 10 upgrade', () => {
  it.each([8, 9])('preserves a newer phone history through a v%i upgrade, later edits, retries and re-pairing', async (version) => {
    const curl = stock('curl', 'Dumbbell Curl', version === 9
      ? { measurement: { loadConvention: 'per_dumbbell' } }
      : {})
    await createLegacyDatabase(async (legacy) => {
      await legacy.table('exercises').add(curl)
      await legacy.table('workoutSessions').add(legacySession('shared', []))
      await legacy.table('syncState').put(SYNCED_STATE)
    }, version)
    await db.open()
    const phone = await buildExportPayload()
    phone.data.exercises = [curl]
    phone.data.workoutSessions.push(legacySession('phone-only', []))
    const storage = new Map([['workout-tracker:cloudAuthPaired', '1']])
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    })
    vi.stubGlobal('window', new EventTarget())
    let remote = { updatedAt: 941, payload: phone }
    const puts: string[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit = {}) => {
      if (init.method === 'PUT') {
        const headers = new Headers(init.headers)
        puts.push(headers.get('X-Snapshot-Base-Updated-At') ?? '')
        expect(headers.get('X-Workout-Snapshot-Protocol')).toBe('2')
        remote = { updatedAt: 950, payload: JSON.parse(String(init.body)) }
      }
      return Response.json({ snapshot: remote })
    })
    try {
      await expect(recoverCloudSnapshot()).rejects.toThrow('cloud copy changed')
      await createProgram('Device-only edit')
      await expect(syncCloudSnapshotNow()).rejects.toThrow('cloud copy changed')
      await advanceAuthEpoch()
      await expect(recoverCloudSnapshot()).rejects.toThrow('cloud copy changed')
      await expect(assertCoachSnapshotBase()).rejects.toThrow('cloud copy changed')
      expect((await getLocalSyncState()).lastSyncedCloudUpdatedAt).toBe(940)
      expect((await buildExportPayload()).data.programs[0]?.name).toBe('Device-only edit')
      expect(remote.payload.data.workoutSessions.map((row) => row.id)).toContain('phone-only')
      expect(puts).toEqual([])

      await restoreCloudSnapshot(await prepareCloudSnapshotRestore())
      expect(await db.workoutSessions.get('phone-only')).toBeDefined()
      expect(await db.programs.count()).toBe(0)
      // The restored old-format mirror itself now needs its count backfill.
      expect((await db.exercises.get('curl'))?.measurement?.dumbbellCount).toBe(2)
      await expect(syncCloudSnapshotNow()).resolves.toBe('uploaded')
      expect(puts).toEqual(['941'])
      expect(remote.payload.data.workoutSessions.map((row) => row.id)).toContain('phone-only')
      expect(remote.payload.data.exercises[0]?.measurement?.dumbbellCount).toBe(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('backfills counts on a database already upgraded by the unit-only version 9', async () => {
    await createLegacyDatabase(async (legacy) => {
      await legacy.table('exercises').add(stock('curl', 'Dumbbell Curl', { measurement: { loadConvention: 'per_dumbbell' } }))
      await legacy.table('workoutSessions').add(legacySession('s', [{ exerciseId: 'curl', loadConvention: 'per_dumbbell' }]))
      await legacy.table('loggedSets').add(legacySet('set', 's', 'curl', { loadConvention: 'per_dumbbell' }))
      await legacy.table('syncState').put(SYNCED_STATE)
    }, 9)
    await db.open()
    expect((await db.exercises.get('curl'))?.measurement?.dumbbellCount).toBe(2)
    expect((await db.workoutSessions.get('s'))?.exerciseSnapshot[0].dumbbellCount).toBe(2)
    expect((await db.loggedSets.get('set'))?.dumbbellCount).toBe(2)
    expect((await getLocalSyncState()).lastSyncedCloudUpdatedAt).toBe(940)
  })

  it('labels untouched stock rows, relabels unknown history, and leaves the rest', async () => {
    const exercises = [
      stock('bench', 'Barbell Bench Press'),
      stock('curl', 'Dumbbell Curl', { measurement: { loadConvention: 'unknown' } }),
      stock('configured', 'Lat Pulldown', {
        measurement: { loadConvention: 'machine_setting' },
      }),
      stock('renamed', 'My Bench'),
      stock('custom', 'Hammer Curl', { isCustom: true }),
      stock('unset', 'Preacher Curl'),
    ]
    const legacyRun = legacySession('s-legacy', [
      { exerciseId: 'bench' },
      { exerciseId: 'curl' },
      { exerciseId: 'configured' },
    ])
    const recordedRun = legacySession('s-recorded', [
      { exerciseId: 'bench', loadConvention: 'per_dumbbell' },
    ])
    const unknownRun = legacySession('s-unknown', [
      { exerciseId: 'bench', loadConvention: 'unknown' },
    ])
    const noSnapshot = {
      ...legacySession('s-nosnap', []),
      exerciseSnapshot: undefined,
    } as unknown as WorkoutSession
    const sets: LoggedSet[] = [
      legacySet('a', 's-legacy', 'bench', { weightLbs: 185 }),
      legacySet('b', 's-legacy', 'curl', { weightLbs: 30, setNumber: 1 }),
      legacySet('c', 's-legacy', 'configured', { weightLbs: 12 }),
      legacySet('d', 's-legacy', 'bench', {
        setNumber: 2,
        loadConvention: 'machine_setting',
      }),
      legacySet('e', 's-recorded', 'bench'),
      legacySet('f', 's-recorded', 'bench', {
        setNumber: 2,
        loadConvention: 'unknown',
      }),
      legacySet('g', 's-unknown', 'bench', { loadConvention: 'unknown' }),
      legacySet('h', 's-nosnap', 'bench'),
      legacySet('i', 'deleted-session', 'bench'),
      legacySet('j', 's-legacy', 'unset'),
      legacySet('k', 's-legacy', 'renamed'),
      legacySet('l', 's-legacy', 'custom'),
    ]
    await createLegacyDatabase(async (legacy) => {
      await legacy.table('exercises').bulkAdd(exercises)
      await legacy
        .table('workoutSessions')
        .bulkAdd([legacyRun, recordedRun, unknownRun, noSnapshot])
      await legacy.table('loggedSets').bulkAdd(sets)
      await legacy.table('syncState').put(SYNCED_STATE)
    })

    await db.open()
    expect(db.verno).toBe(10)

    const exerciseById = new Map(
      (await db.exercises.toArray()).map((row) => [row.id, row]),
    )
    expect(exerciseById.get('bench')).toEqual({
      ...exercises[0],
      measurement: { loadConvention: 'total' },
    })
    expect(exerciseById.get('curl')).toEqual({
      ...exercises[1],
      measurement: { loadConvention: 'per_dumbbell', dumbbellCount: 2 },
    })
    for (const row of exercises.slice(2)) {
      expect(exerciseById.get(row.id), row.id).toEqual(row)
    }

    const sessionById = new Map(
      (await db.workoutSessions.toArray()).map((row) => [row.id, row]),
    )
    expect(sessionById.get('s-legacy')).toEqual({
      ...legacyRun,
      exerciseSnapshot: [
        { ...legacyRun.exerciseSnapshot[0], loadConvention: 'total' },
        {
          ...legacyRun.exerciseSnapshot[1],
          loadConvention: 'per_dumbbell',
          dumbbellCount: 2,
        },
        legacyRun.exerciseSnapshot[2],
      ],
    })
    expect(sessionById.get('s-recorded')).toEqual(recordedRun)
    expect(sessionById.get('s-unknown')?.exerciseSnapshot[0].loadConvention).toBe(
      'total',
    )
    expect(sessionById.get('s-nosnap')).toEqual(noSnapshot)

    const expected: Record<string, LoggedSet['loadConvention']> = {
      a: 'total',
      b: 'per_dumbbell',
      f: 'total',
      g: 'total',
      h: 'total',
    }
    const stored = new Map(
      (await db.loggedSets.toArray()).map((row) => [row.id, row]),
    )
    expect(stored.size).toBe(sets.length)
    for (const original of sets) {
      const convention = expected[original.id]
      expect(stored.get(original.id), original.id).toEqual(
        convention === undefined
          ? original
          : {
              ...original,
              loadConvention: convention,
              ...(convention === 'per_dumbbell' ? { dumbbellCount: 2 } : {}),
            },
      )
    }

    const sync = (await db.syncState.get('local')) as LocalSyncState
    expect(sync.localRevision).toBe(6)
    expect(sync.syncedRevision).toBe(5)
    expect(typeof sync.pendingSince).toBe('number')
    expect(sync.lastMutationAt).toBe(sync.pendingSince)
    expect(sync.datasetEpoch).toBe(2)
    expect(sync.authEpoch).toBe(3)
    expect(sync.lastSyncedCloudUpdatedAt).toBe(940)
    const state = await getLocalSyncState()
    expect(state.localRevision > state.syncedRevision).toBe(true)
  })

  it('gives legacy dumbbell history its count, and fills an already per-dumbbell stock exercise', async () => {
    const exercises = [
      stock('curl', 'Dumbbell Curl'),
      stock('tri', 'Overhead Tricep Extension (Dumbbell)'),
      // Labelled per dumbbell before counts existed.
      stock('hammer', 'Hammer Curl', { measurement: { loadConvention: 'per_dumbbell' } }),
      // The user's own exercises and choices.
      stock('custom', 'Arnold Press', {
        isCustom: true,
        measurement: { loadConvention: 'per_dumbbell' },
      }),
      stock('renamed', 'My Shrug', { measurement: { loadConvention: 'per_dumbbell' } }),
      stock('configured', 'Dumbbell Lateral Raise', {
        measurement: { loadConvention: 'total' },
      }),
    ]
    const legacyRun = legacySession('s1', [
      { exerciseId: 'curl' },
      { exerciseId: 'tri' },
      { exerciseId: 'hammer', loadConvention: 'per_dumbbell' },
      { exerciseId: 'custom', loadConvention: 'per_dumbbell' },
      { exerciseId: 'renamed', loadConvention: 'per_dumbbell' },
      { exerciseId: 'configured', loadConvention: 'total' },
    ])
    const olderRun = legacySession('s0', [{ exerciseId: 'hammer' }])
    const sets: LoggedSet[] = [
      legacySet('curl-1', 's1', 'curl', { weightLbs: 30, reps: 10 }),
      legacySet('tri-1', 's1', 'tri', { weightLbs: 50, reps: 10 }),
      legacySet('hammer-1', 's1', 'hammer', {
        weightLbs: 25,
        reps: 10,
        loadConvention: 'per_dumbbell',
        setKind: 'working',
      }),
      legacySet('hammer-old', 's0', 'hammer', { weightLbs: 20, reps: 10 }),
      legacySet('custom-1', 's1', 'custom', {
        weightLbs: 35,
        reps: 8,
        loadConvention: 'per_dumbbell',
      }),
      legacySet('renamed-1', 's1', 'renamed', {
        weightLbs: 60,
        reps: 8,
        loadConvention: 'per_dumbbell',
      }),
      legacySet('configured-1', 's1', 'configured', {
        weightLbs: 40,
        reps: 12,
        loadConvention: 'total',
      }),
    ]
    await createLegacyDatabase(async (legacy) => {
      await legacy.table('exercises').bulkAdd(exercises)
      await legacy.table('workoutSessions').bulkAdd([legacyRun, olderRun])
      await legacy.table('loggedSets').bulkAdd(sets)
      await legacy.table('syncState').put(SYNCED_STATE)
    })

    await db.open()
    expect(db.verno).toBe(10)

    const exerciseById = new Map(
      (await db.exercises.toArray()).map((row) => [row.id, row]),
    )
    expect(exerciseById.get('curl')?.measurement).toEqual({
      loadConvention: 'per_dumbbell',
      dumbbellCount: 2,
    })
    expect(exerciseById.get('tri')?.measurement).toEqual({
      loadConvention: 'per_dumbbell',
      dumbbellCount: 1,
    })
    expect(exerciseById.get('hammer')).toEqual({
      ...exercises[2],
      measurement: { loadConvention: 'per_dumbbell', dumbbellCount: 2 },
    })
    for (const row of exercises.slice(3)) {
      expect(exerciseById.get(row.id), row.id).toEqual(row)
    }

    const s1 = await db.workoutSessions.get('s1')
    expect(s1?.exerciseSnapshot).toEqual([
      { ...legacyRun.exerciseSnapshot[0], loadConvention: 'per_dumbbell', dumbbellCount: 2 },
      { ...legacyRun.exerciseSnapshot[1], loadConvention: 'per_dumbbell', dumbbellCount: 1 },
      { ...legacyRun.exerciseSnapshot[2], dumbbellCount: 2 },
      legacyRun.exerciseSnapshot[3],
      legacyRun.exerciseSnapshot[4],
      legacyRun.exerciseSnapshot[5],
    ])
    // The older run of the already-labelled exercise read as unknown and stays so.
    expect(await db.workoutSessions.get('s0')).toEqual(olderRun)

    const stored = new Map((await db.loggedSets.toArray()).map((row) => [row.id, row]))
    const original = new Map(sets.map((row) => [row.id, row]))
    expect(stored.get('curl-1')).toEqual({
      ...original.get('curl-1'),
      loadConvention: 'per_dumbbell',
      dumbbellCount: 2,
    })
    expect(stored.get('tri-1')).toEqual({
      ...original.get('tri-1'),
      loadConvention: 'per_dumbbell',
      dumbbellCount: 1,
    })
    expect(stored.get('hammer-1')).toEqual({
      ...original.get('hammer-1'),
      dumbbellCount: 2,
    })
    for (const id of ['hammer-old', 'custom-1', 'renamed-1', 'configured-1']) {
      expect(stored.get(id), id).toEqual(original.get(id))
    }

    // Volume now counts the stock dumbbell work and still excludes the
    // custom and renamed per-dumbbell sets that have no count.
    expect(
      summarizeTonnage(
        (await db.loggedSets.where('workoutSessionId').equals('s1').toArray()),
        s1?.exerciseSnapshot,
      ),
    ).toEqual({
      tonnage: 30 * 2 * 10 + 50 * 1 * 10 + 25 * 2 * 10 + 40 * 12,
      countedSets: 4,
      excludedSets: 2,
      assumedUnitSets: 0,
    })

    const sync = (await db.syncState.get('local')) as LocalSyncState
    expect(sync.localRevision).toBe(6)
    expect(sync.syncedRevision).toBe(5)
  })

  it('changes nothing when the only dumbbell exercises are already counted', async () => {
    const exercises = [
      stock('hammer', 'Hammer Curl', {
        measurement: { loadConvention: 'per_dumbbell', dumbbellCount: 1 },
      }),
    ]
    const session = legacySession('s', [
      { exerciseId: 'hammer', loadConvention: 'per_dumbbell' },
    ])
    const set = legacySet('a', 's', 'hammer', { loadConvention: 'per_dumbbell' })
    await createLegacyDatabase(async (legacy) => {
      await legacy.table('exercises').bulkAdd(exercises)
      await legacy.table('workoutSessions').add(session)
      await legacy.table('loggedSets').add(set)
      await legacy.table('syncState').put(SYNCED_STATE)
    })
    await db.open()
    expect(await db.exercises.toArray()).toEqual(exercises)
    expect(await db.workoutSessions.toArray()).toEqual([session])
    expect(await db.loggedSets.toArray()).toEqual([set])
    expect(await db.syncState.get('local')).toEqual(SYNCED_STATE)
  })

  it('adds the change to edits that are already pending', async () => {
    const pending: LocalSyncState = {
      ...SYNCED_STATE,
      localRevision: 7,
      pendingSince: 800,
    }
    await createLegacyDatabase(async (legacy) => {
      await legacy.table('exercises').add(stock('bench', 'Barbell Bench Press'))
      await legacy.table('syncState').put(pending)
    })
    await db.open()
    const sync = await db.syncState.get('local')
    expect(sync?.localRevision).toBe(8)
    expect(sync?.syncedRevision).toBe(5)
    expect(sync?.pendingSince).toBe(800)
  })

  it('does not make a device that has never uploaded push over the mirror', async () => {
    // Never synced (no row), and freshly re-paired with no edits since: in
    // both, an upload would replace a mirror this device has never written.
    const cleanAfterPairing: LocalSyncState = {
      ...SYNCED_STATE,
      localRevision: 4,
      syncedRevision: 0,
      pendingSince: null,
      lastSyncedAt: null,
      lastSyncedCloudUpdatedAt: null,
      authEpoch: 4,
    }
    for (const row of [undefined, cleanAfterPairing]) {
      await createLegacyDatabase(async (legacy) => {
        await legacy.table('exercises').add(stock('bench', 'Barbell Bench Press'))
        if (row) await legacy.table('syncState').put(row)
      })
      await db.open()
      expect((await db.exercises.get('bench'))?.measurement).toEqual({
        loadConvention: 'total',
      })
      expect(await db.syncState.get('local')).toEqual(row)
    }
  })

  it('changes nothing, including the sync record, when nothing qualifies', async () => {
    const exercises = [
      stock('bench', 'Barbell Bench Press', {
        measurement: { loadConvention: 'total' },
      }),
      stock('custom', 'Dumbbell Curl', { isCustom: true }),
      stock('unset', 'Preacher Curl'),
    ]
    const session = legacySession('s', [{ exerciseId: 'bench' }])
    const set = legacySet('a', 's', 'custom')
    await createLegacyDatabase(async (legacy) => {
      await legacy.table('exercises').bulkAdd(exercises)
      await legacy.table('workoutSessions').add(session)
      await legacy.table('loggedSets').add(set)
      await legacy.table('syncState').put(SYNCED_STATE)
    })
    await db.open()
    expect(db.verno).toBe(10)
    expect(await db.exercises.toArray()).toEqual(
      expect.arrayContaining(exercises),
    )
    expect(await db.workoutSessions.toArray()).toEqual([session])
    expect(await db.loggedSets.toArray()).toEqual([set])
    expect(await db.syncState.get('local')).toEqual(SYNCED_STATE)
  })

  it('does not create a sync record on an empty database', async () => {
    await createLegacyDatabase(async () => {})
    await db.open()
    expect(await db.syncState.count()).toBe(0)
  })
})

async function legacyPayload() {
  await db.exercises.bulkAdd([
    stock('bench', 'Barbell Bench Press'),
    stock('configured', 'Lat Pulldown', {
      measurement: { loadConvention: 'machine_setting' },
    }),
    // Written before counts existed: one untouched, one already per dumbbell.
    stock('curl', 'Dumbbell Curl'),
    stock('hammer', 'Hammer Curl', { measurement: { loadConvention: 'per_dumbbell' } }),
  ])
  await db.workoutSessions.add(
    legacySession('s', [
      { exerciseId: 'bench' },
      { exerciseId: 'configured' },
      { exerciseId: 'curl' },
      { exerciseId: 'hammer', loadConvention: 'per_dumbbell' },
    ]),
  )
  await db.loggedSets.bulkAdd([
    legacySet('a', 's', 'bench'),
    legacySet('b', 's', 'configured', { weightLbs: 9 }),
    legacySet('c', 's', 'curl', { weightLbs: 30 }),
    legacySet('d', 's', 'hammer', { weightLbs: 25, loadConvention: 'per_dumbbell' }),
  ])
  const payload = await buildExportPayload()
  await Promise.all(db.tables.map((table) => table.clear()))
  return payload
}

async function expectLabelled() {
  const bench = await db.exercises.get('bench')
  expect(bench?.measurement).toEqual({ loadConvention: 'total' })
  expect((await db.exercises.get('configured'))?.measurement).toEqual({
    loadConvention: 'machine_setting',
  })
  expect((await db.exercises.get('curl'))?.measurement).toEqual({
    loadConvention: 'per_dumbbell',
    dumbbellCount: 2,
  })
  expect((await db.exercises.get('hammer'))?.measurement).toEqual({
    loadConvention: 'per_dumbbell',
    dumbbellCount: 2,
  })
  const session = await db.workoutSessions.get('s')
  expect(
    session?.exerciseSnapshot.map((row) => [row.loadConvention, row.dumbbellCount]),
  ).toEqual([
    ['total', undefined],
    [undefined, undefined],
    ['per_dumbbell', 2],
    ['per_dumbbell', 2],
  ])
  expect((await db.loggedSets.get('a'))?.loadConvention).toBe('total')
  expect((await db.loggedSets.get('b'))?.loadConvention).toBeUndefined()
  expect(await db.loggedSets.get('c')).toMatchObject({
    loadConvention: 'per_dumbbell',
    dumbbellCount: 2,
  })
  expect(await db.loggedSets.get('d')).toMatchObject({
    loadConvention: 'per_dumbbell',
    dumbbellCount: 2,
  })
}

describe('backup import and cloud restore', () => {
  it('does not count a freshly seeded library as local personal data', async () => {
    await seedIfEmpty()
    expect((await readLocalRestoreInfo()).personalData).toBe(false)
    const bench = (await db.exercises.toArray()).find(
      (row) => row.name === 'Barbell Bench Press',
    )
    await db.exercises.update(bench!.id, {
      measurement: { loadConvention: 'machine_setting' },
    })
    expect((await readLocalRestoreInfo()).personalData).toBe(true)
  })

  it('counts a changed dumbbell count on a stock exercise as local personal data', async () => {
    await seedIfEmpty()
    const curl = (await db.exercises.toArray()).find(
      (row) => row.name === 'Dumbbell Curl',
    )
    await db.exercises.update(curl!.id, {
      measurement: { loadConvention: 'per_dumbbell', dumbbellCount: 1 },
    })
    expect((await readLocalRestoreInfo()).personalData).toBe(true)
  })

  it('labels an older backup on import and leaves it pending', async () => {
    const payload = await legacyPayload()
    await importPayload(JSON.stringify(payload))
    await expectLabelled()
    const state = await getLocalSyncState()
    expect(state.localRevision).toBeGreaterThan(state.syncedRevision)
  })

  it('labels an older cloud copy on restore and leaves the difference pending', async () => {
    const payload = await legacyPayload()
    const before = (await readLocalRestoreInfo()).state
    await restoreSnapshotPayload(payload, {
      authEpoch: before.authEpoch,
      datasetEpoch: before.datasetEpoch,
      localRevision: before.localRevision,
      cloudUpdatedAt: 12345,
    })
    await expectLabelled()
    const state = await getLocalSyncState()
    expect(state.datasetEpoch).toBe(before.datasetEpoch + 1)
    expect(state.lastSyncedCloudUpdatedAt).toBe(12345)
    expect(state.syncedRevision).toBe(before.localRevision + 1)
    expect(state.localRevision).toBe(before.localRevision + 2)
    expect(typeof state.pendingSince).toBe('number')
  })

  it('restores an already-labelled cloud copy as clean', async () => {
    await importPayload(JSON.stringify(await legacyPayload()))
    const labelled = await buildExportPayload()
    const before = (await readLocalRestoreInfo()).state
    await restoreSnapshotPayload(labelled, {
      authEpoch: before.authEpoch,
      datasetEpoch: before.datasetEpoch,
      localRevision: before.localRevision,
      cloudUpdatedAt: 777,
    })
    await expectLabelled()
    const state = await getLocalSyncState()
    expect(state.localRevision).toBe(state.syncedRevision)
    expect(state.pendingSince).toBeNull()
  })
})

describe('after the upgrade', () => {
  it('compares a new total set with a relabelled old set of the same lift', async () => {
    const bench = stock('bench', 'Barbell Bench Press')
    await createLegacyDatabase(async (legacy) => {
      await legacy.table('exercises').add(bench)
      await legacy
        .table('workoutSessions')
        .add(legacySession('old', [{ exerciseId: 'bench' }], 2000))
      await legacy
        .table('loggedSets')
        .add(legacySet('old-set', 'old', 'bench', { weightLbs: 185, reps: 5 }))
    })
    await db.open()

    const sessionId = await startSession(null, null)
    await appendExerciseToSession(sessionId, 'bench')
    await recordPreWorkoutCheckIn(sessionId, 7)
    await logSet({
      sessionId,
      exerciseId: 'bench',
      weightLbs: 195,
      reps: 5,
      rpe: null,
      setKind: 'working',
    })
    await endSession(sessionId)

    const newSet = (await db.loggedSets.where('workoutSessionId').equals(sessionId).toArray())[0]
    expect(newSet.loadConvention).toBe('total')

    const trend = await getRecentSessionE1RMsForExercise('bench', undefined, 10)
    expect(trend.convention).toBe('total')
    expect(trend.points).toHaveLength(2)
    expect(trend.excludedOtherConventionSessionCount).toBe(0)
    expect(trend.includesAssumedUnits).toBe(false)

    const summary = await loadWorkoutSummary(sessionId)
    const row = summary.exercises.find((item) => item.exerciseId === 'bench')
    expect(row?.last).toMatchObject({
      kind: 'compared',
      trend: 'up',
      top: { weightLbs: 185, reps: 5, convention: 'total' },
    })
  })
})
