import { describe, expect, it } from 'vitest'
import type {
  Exercise,
  LoadConvention,
  LoggedSet,
  SessionExerciseSnapshot,
  SetKind,
  WorkoutSession,
} from '../db/types'
import {
  bestPrevious,
  bestTitle,
  buildWorkoutSummary,
  durationDeltaText,
  durationMinutes,
  formatTopSet,
  isPositiveVolumeDelta,
  setDeltaText,
  volumeDeltaText,
  type WorkoutSummaryInput,
} from './workoutSummary'

const MIN = 60_000
// Wed 2 Dec 2026, 18:00 local. Monday of that ISO week is 30 Nov.
const WED = new Date(2026, 11, 2, 18, 0).getTime()
const MON = new Date(2026, 10, 30, 18, 0).getTime()
const LAST_WEEK = new Date(2026, 10, 25, 18, 0).getTime()

function exercise(id: string, overrides: Partial<Exercise> = {}): Exercise {
  return {
    id,
    name: id,
    primaryMuscle: 'chest',
    secondaryMuscles: [],
    notes: '',
    defaultRestSeconds: 90,
    isCustom: true,
    hiddenFromLibrary: false,
    createdAt: 0,
    ...overrides,
  }
}

function snap(
  exerciseId: string,
  targetSets: number,
  overrides: Partial<SessionExerciseSnapshot> = {},
): SessionExerciseSnapshot {
  return {
    exerciseId,
    order: 0,
    targetSets,
    targetRepRange: '8-12',
    ...overrides,
  }
}

function session(
  id: string,
  startedAt: number,
  minutes: number,
  overrides: Partial<WorkoutSession> = {},
): WorkoutSession {
  return {
    id,
    sessionTemplateId: null,
    programId: null,
    name: 'Push A',
    programName: null,
    exerciseSnapshot: [],
    startedAt,
    completedAt: startedAt + minutes * MIN,
    postWorkoutFeedback: null,
    ...overrides,
  }
}

let seq = 0
function set(
  s: WorkoutSession,
  exerciseId: string,
  weightLbs: number,
  reps: number,
  options: { kind?: SetKind; convention?: LoadConvention | null } = {},
): LoggedSet {
  seq += 1
  const row: LoggedSet = {
    id: `set-${seq}`,
    workoutSessionId: s.id,
    exerciseId,
    setNumber: seq,
    weightLbs,
    reps,
    rpe: null,
    loggedAt: s.startedAt + seq * 1000,
    setKind: options.kind ?? 'working',
  }
  if (options.convention !== null) {
    row.loadConvention = options.convention ?? 'total'
  }
  return row
}

function build(
  current: WorkoutSession,
  sets: LoggedSet[],
  history: { sessions: WorkoutSession[]; sets: LoggedSet[] } = {
    sessions: [],
    sets: [],
  },
  extra: Partial<WorkoutSummaryInput> = {},
) {
  const ids = new Set([
    ...sets.map((s) => s.exerciseId),
    ...history.sets.map((s) => s.exerciseId),
  ])
  const exercises = new Map(Array.from(ids).map((id) => [id, exercise(id)]))
  return buildWorkoutSummary({
    session: current,
    sets,
    exercises,
    otherSessions: history.sessions,
    otherSets: history.sets,
    activeProgram: null,
    ...extra,
  })
}

describe('buildWorkoutSummary — facts', () => {
  it('reports duration, working sets, planned sets and volume', () => {
    const today = session('today', WED, 58, {
      exerciseSnapshot: [snap('bench', 3), snap('fly', 2)],
    })
    const sets = [
      set(today, 'bench', 185, 8),
      set(today, 'bench', 185, 7),
      set(today, 'fly', 40, 12),
    ]
    const summary = build(today, sets)
    expect(summary.facts.durationMinutes).toBe(58)
    expect(summary.facts.workingSets).toBe(3)
    expect(summary.facts.plannedSets).toBe(5)
    expect(summary.facts.exerciseCount).toBe(2)
    expect(summary.facts.volume.tonnage).toBe(185 * 8 + 185 * 7 + 40 * 12)
    expect(summary.unfinishedSetTotal).toBe(2)
  })

  it('has no planned total for a freestyle session', () => {
    const today = session('today', WED, 30)
    const summary = build(today, [set(today, 'bench', 135, 8)])
    expect(summary.facts.plannedSets).toBeNull()
    expect(summary.facts.exerciseCount).toBe(1)
    expect(summary.unfinishedSetTotal).toBe(0)
  })

  it('rounds duration to whole minutes with a one-minute floor', () => {
    expect(durationMinutes(0, 29.4 * MIN)).toBe(29)
    expect(durationMinutes(0, 29.6 * MIN)).toBe(30)
    expect(durationMinutes(0, 10_000)).toBe(1)
    expect(durationMinutes(0, 0)).toBe(1)
  })

  it('reports volume as unavailable when no set supports tonnage', () => {
    const prev = session('prev', LAST_WEEK, 40, { sessionTemplateId: 't1' })
    const today = session('today', WED, 40, { sessionTemplateId: 't1' })
    const summary = build(
      today,
      [set(today, 'press', 7, 10, { convention: 'machine_setting' })],
      {
        sessions: [prev],
        sets: [set(prev, 'press', 150, 10)],
      },
    )
    expect(summary.facts.volume).toMatchObject({ countedSets: 0, excludedSets: 1 })
    expect(summary.comparison).not.toBeNull()
    // Both sessions must have counted sets for a volume delta.
    expect(summary.comparison?.volumeDelta).toBeNull()
  })

  it('counts warm-ups in volume (as the workout strip did) but nowhere else', () => {
    const today = session('today', WED, 40, {
      exerciseSnapshot: [snap('bench', 1)],
    })
    const sets = [
      set(today, 'bench', 225, 1, { kind: 'warmup' }),
      set(today, 'bench', 185, 8),
    ]
    const summary = build(today, sets)
    expect(summary.facts.workingSets).toBe(1)
    expect(summary.facts.volume.tonnage).toBe(225 + 185 * 8)
    expect(summary.exercises[0].today).toEqual({
      weightLbs: 185,
      reps: 8,
      convention: 'total',
    })
    expect(summary.weekly).toEqual([{ muscle: 'chest', today: 1, week: 1 }])
  })
})

describe('buildWorkoutSummary — same-template comparison', () => {
  it('reads both snapshots for older sets, preserving a like-for-like partial delta', () => {
    const snapshot = [
      snap('bench', 1, { loadConvention: 'total' }),
      snap('pullup', 1, { loadConvention: 'assistance' }),
      snap('machine', 1, { loadConvention: 'machine_setting' }),
    ]
    const prev = session('prev', MON, 40, { sessionTemplateId: 't', exerciseSnapshot: snapshot })
    const today = session('today', WED, 40, { sessionTemplateId: 't', exerciseSnapshot: snapshot })
    const workout = (s: WorkoutSession, reps: number) => [
      set(s, 'bench', 100, reps, { convention: null }),
      set(s, 'pullup', 40, 8, { convention: null }),
      set(s, 'machine', 7, reps, { convention: null }),
    ]
    const summary = build(today, workout(today, 11), { sessions: [prev], sets: workout(prev, 10) })
    expect(summary.facts.volume).toEqual({
      tonnage: 1100, countedSets: 1, excludedSets: 2, assumedUnitSets: 0,
    })
    expect(summary.comparison?.volumeDelta).toBe(100)
  })

  it('withholds the volume change when the same lift moves from total to per-dumbbell recording', () => {
    const prev = session('prev', MON, 40, { sessionTemplateId: 't' })
    const today = session('today', WED, 40, { sessionTemplateId: 't' })
    const summary = build(today, [
      set(today, 'bench', 100, 10),
      set(today, 'curl', 20, 10, { convention: 'per_dumbbell' }),
    ], { sessions: [prev], sets: [set(prev, 'bench', 100, 10), set(prev, 'curl', 40, 10)] })
    expect(summary.facts.volume).toMatchObject({ tonnage: 1000, countedSets: 1, excludedSets: 1 })
    expect(summary.comparison?.volumeDelta).toBeNull()
    expect(summary.exercises.find(row => row.exerciseId === 'curl')?.last.kind).toBe('different_unit')
  })

  it('counts dumbbell sets with a recorded count and compares two workouts that both have dumbbell work', () => {
    const snapshot = [
      snap('bench', 1, { loadConvention: 'total' }),
      snap('curl', 1, { loadConvention: 'per_dumbbell', dumbbellCount: 2 }),
      snap('tri', 1, { loadConvention: 'per_dumbbell', dumbbellCount: 1 }),
    ]
    const prev = session('prev', MON, 40, { sessionTemplateId: 't', exerciseSnapshot: snapshot })
    const today = session('today', WED, 40, { sessionTemplateId: 't', exerciseSnapshot: snapshot })
    const workout = (s: WorkoutSession, curlLbs: number) => [
      set(s, 'bench', 100, 10),
      // Counted through the plan row.
      set(s, 'curl', curlLbs, 10, { convention: 'per_dumbbell' }),
      // Counted through the set's own frozen count.
      { ...set(s, 'tri', 50, 10, { convention: 'per_dumbbell' }), dumbbellCount: 1 as const },
    ]
    const summary = build(today, workout(today, 25), {
      sessions: [prev],
      sets: workout(prev, 20),
    })
    expect(summary.facts.volume).toEqual({
      tonnage: 100 * 10 + 25 * 2 * 10 + 50 * 1 * 10,
      countedSets: 3,
      excludedSets: 0,
      assumedUnitSets: 0,
    })
    expect(summary.comparison?.volumeDelta).toBe((25 - 20) * 2 * 10)
  })

  it('still excludes per-dumbbell sets with no count, and compares when both workouts left them out', () => {
    const snapshot = [
      snap('bench', 1, { loadConvention: 'total' }),
      snap('curl', 1, { loadConvention: 'per_dumbbell' }),
    ]
    const prev = session('prev', MON, 40, { sessionTemplateId: 't', exerciseSnapshot: snapshot })
    const today = session('today', WED, 40, { sessionTemplateId: 't', exerciseSnapshot: snapshot })
    const workout = (s: WorkoutSession, benchReps: number) => [
      set(s, 'bench', 100, benchReps),
      set(s, 'curl', 20, 10, { convention: 'per_dumbbell' }),
    ]
    const summary = build(today, workout(today, 11), {
      sessions: [prev],
      sets: workout(prev, 10),
    })
    expect(summary.facts.volume).toEqual({
      tonnage: 1100, countedSets: 1, excludedSets: 1, assumedUnitSets: 0,
    })
    expect(summary.comparison?.volumeDelta).toBe(100)
  })

  it('withholds the volume change when a dumbbell lift is counted in one workout and not the other', () => {
    const prev = session('prev', MON, 40, {
      sessionTemplateId: 't',
      exerciseSnapshot: [snap('bench', 1), snap('curl', 1, { loadConvention: 'per_dumbbell' })],
    })
    const today = session('today', WED, 40, {
      sessionTemplateId: 't',
      exerciseSnapshot: [
        snap('bench', 1),
        snap('curl', 1, { loadConvention: 'per_dumbbell', dumbbellCount: 2 }),
      ],
    })
    const summary = build(
      today,
      [set(today, 'bench', 100, 10), set(today, 'curl', 20, 10, { convention: 'per_dumbbell' })],
      {
        sessions: [prev],
        sets: [set(prev, 'bench', 100, 10), set(prev, 'curl', 20, 10, { convention: 'per_dumbbell' })],
      },
    )
    expect(summary.facts.volume.tonnage).toBe(1000 + 400)
    // Last time the curls were left out of the total, so a +400 would be bookkeeping.
    expect(summary.comparison?.volumeDelta).toBeNull()
  })

  it('labels assumed pounds and withholds a change against a differently recorded total', () => {
    const prev = session('prev', MON, 40, { sessionTemplateId: 't' })
    const today = session('today', WED, 40, { sessionTemplateId: 't' })
    const summary = build(today, [set(today, 'curl', 20, 10, { convention: null })], {
      sessions: [prev], sets: [set(prev, 'curl', 40, 10)],
    })
    expect(summary.facts.volume.assumedUnitSets).toBe(1)
    expect(summary.comparison?.volumeDelta).toBeNull()
  })

  function withPrevious(prevMinutes: number, prevSets: (p: WorkoutSession) => LoggedSet[]) {
    const older = session('older', LAST_WEEK - 7 * 24 * 60 * MIN, 90, {
      sessionTemplateId: 't1',
    })
    const prev = session('prev', LAST_WEEK, prevMinutes, {
      sessionTemplateId: 't1',
      name: 'Push A',
    })
    // A more recent session of another template must not be the baseline.
    const other = session('other', MON, 20, { sessionTemplateId: 't2' })
    const inProgress = session('open', MON + 60 * MIN, 0, {
      sessionTemplateId: 't1',
      completedAt: null,
    })
    const today = session('today', WED, 58, { sessionTemplateId: 't1' })
    return {
      today,
      prev,
      history: {
        sessions: [older, prev, other, inProgress],
        sets: [
          set(older, 'bench', 100, 5),
          ...prevSets(prev),
          set(other, 'row', 100, 10),
          set(inProgress, 'bench', 300, 10),
        ],
      },
    }
  }

  it('reports increases against the latest completed session of the template', () => {
    const { today, history } = withPrevious(54, (p) => [
      set(p, 'bench', 100, 10),
    ])
    const summary = build(
      today,
      [set(today, 'bench', 100, 10), set(today, 'bench', 100, 5)],
      history,
    )
    expect(summary.comparison).toMatchObject({
      sessionId: 'prev',
      sessionName: 'Push A',
      durationDeltaMinutes: 4,
      workingSetDelta: 1,
      volumeDelta: 500,
    })
    expect(durationDeltaText(4)).toBe('4 min longer')
    expect(setDeltaText(1)).toBe('+1')
    expect(volumeDeltaText(500)).toBe('+500')
    expect(isPositiveVolumeDelta(500)).toBe(true)
  })

  it('reports decreases', () => {
    const { today, history } = withPrevious(62, (p) => [
      set(p, 'bench', 100, 10),
      set(p, 'bench', 100, 10),
      set(p, 'bench', 100, 10),
    ])
    const summary = build(
      today,
      [set(today, 'bench', 100, 10), set(today, 'bench', 100, 5)],
      history,
    )
    expect(summary.comparison).toMatchObject({
      durationDeltaMinutes: -4,
      workingSetDelta: -1,
      volumeDelta: -1500,
    })
    expect(durationDeltaText(-4)).toBe('4 min shorter')
    expect(setDeltaText(-1)).toBe('−1')
    expect(volumeDeltaText(-1500)).toBe(`−${(1500).toLocaleString()}`)
    expect(isPositiveVolumeDelta(-1500)).toBe(false)
  })

  it('reports no change', () => {
    const { today, history } = withPrevious(58, (p) => [
      set(p, 'bench', 100, 10),
    ])
    const summary = build(today, [set(today, 'bench', 100, 10)], history)
    expect(summary.comparison).toMatchObject({
      durationDeltaMinutes: 0,
      workingSetDelta: 0,
      volumeDelta: 0,
    })
    expect(durationDeltaText(0)).toBe('Same length')
    expect(setDeltaText(0)).toBe('Same as last')
    expect(volumeDeltaText(0)).toBe('Same')
    expect(isPositiveVolumeDelta(0)).toBe(false)
  })

  it('has no comparison for a freestyle session or a first run of a template', () => {
    const prev = session('prev', LAST_WEEK, 40)
    const freestyle = session('today', WED, 40)
    expect(
      build(freestyle, [set(freestyle, 'bench', 100, 10)], {
        sessions: [prev],
        sets: [set(prev, 'bench', 100, 10)],
      }).comparison,
    ).toBeNull()

    const firstRun = session('today2', WED, 40, { sessionTemplateId: 'new' })
    expect(build(firstRun, [set(firstRun, 'bench', 100, 10)]).comparison).toBeNull()
  })
})

describe('buildWorkoutSummary — top sets and bests', () => {
  it('marks every exercise as first time when there is no history', () => {
    const today = session('today', WED, 30)
    const summary = build(today, [
      set(today, 'bench', 135, 8),
      set(today, 'curl', 60, 10),
    ])
    expect(summary.exercises.map((r) => r.last.kind)).toEqual([
      'first_time',
      'first_time',
    ])
    expect(summary.firstTimeCount).toBe(2)
    expect(summary.bests).toEqual([])
  })

  it('awards "heaviest set so far" when the top weight beats every earlier weight', () => {
    const old = session('old', LAST_WEEK - 3 * 24 * 60 * MIN, 50)
    const prev = session('prev', LAST_WEEK, 50)
    const today = session('today', WED, 50)
    const summary = build(
      today,
      [set(today, 'incline', 70, 9), set(today, 'incline', 65, 10)],
      {
        sessions: [old, prev],
        sets: [set(old, 'incline', 60, 12), set(prev, 'incline', 65, 10)],
      },
    )
    const row = summary.exercises[0]
    expect(row.today).toMatchObject({ weightLbs: 70, reps: 9 })
    expect(row.last).toMatchObject({
      kind: 'compared',
      top: { weightLbs: 65, reps: 10 },
      trend: 'up',
    })
    expect(summary.bests).toHaveLength(1)
    expect(summary.bests[0]).toMatchObject({ kind: 'heaviest', previous: 65 })
    expect(bestTitle(summary.bests[0])).toBe('Heaviest set so far')
    expect(bestPrevious(summary.bests[0])).toBe('was 65 lb')
    expect(formatTopSet(summary.bests[0].set)).toBe('70 × 9')
  })

  it('awards "most reps at W" only for a weight that exists in history, picking the hardest', () => {
    const old = session('old', LAST_WEEK - 3 * 24 * 60 * MIN, 50)
    const prev = session('prev', LAST_WEEK, 50)
    const today = session('today', WED, 50)
    const summary = build(
      today,
      [
        set(today, 'bench', 185, 8),
        set(today, 'bench', 175, 12),
        // Not in history, so it can never be a "most reps at" weight.
        set(today, 'bench', 180, 20),
      ],
      {
        sessions: [old, prev],
        sets: [
          set(old, 'bench', 190, 3),
          set(old, 'bench', 175, 10),
          set(prev, 'bench', 185, 7),
        ],
      },
    )
    expect(summary.exercises[0].last).toMatchObject({
      kind: 'compared',
      top: { weightLbs: 185, reps: 7 },
      trend: 'up',
    })
    expect(summary.bests).toHaveLength(1)
    const best = summary.bests[0]
    expect(best).toMatchObject({
      kind: 'most_reps_at_weight',
      set: { weightLbs: 185, reps: 8 },
      previous: 7,
    })
    expect(bestTitle(best)).toBe('Most reps at 185 lb')
    expect(bestPrevious(best)).toBe('was 7 reps')
  })

  it('gives no best when nothing beats history, and trends down neutrally', () => {
    const prev = session('prev', LAST_WEEK, 50)
    const today = session('today', WED, 50)
    const summary = build(today, [set(today, 'fly', 40, 12)], {
      sessions: [prev],
      sets: [set(prev, 'fly', 40, 13)],
    })
    expect(summary.exercises[0].last).toMatchObject({ trend: 'down' })
    expect(summary.bests).toEqual([])
  })

  it('never awards a best to a first-time exercise', () => {
    const prev = session('prev', LAST_WEEK, 50)
    const today = session('today', WED, 50)
    const summary = build(
      today,
      [set(today, 'pulldown', 120, 10), set(today, 'curl', 200, 10)],
      { sessions: [prev], sets: [set(prev, 'pulldown', 110, 10)] },
    )
    expect(summary.bests.map((b) => b.exerciseId)).toEqual(['pulldown'])
    expect(
      summary.exercises.find((r) => r.exerciseId === 'curl')?.last.kind,
    ).toBe('first_time')
    expect(summary.firstTimeCount).toBe(1)
  })

  it('does not compare across units: different-unit history gives no trend and no best', () => {
    const prev = session('prev', LAST_WEEK, 50)
    const today = session('today', WED, 50)
    const summary = build(today, [set(today, 'db-press', 80, 10)], {
      sessions: [prev],
      sets: [set(prev, 'db-press', 40, 10, { convention: 'per_dumbbell' })],
    })
    expect(summary.exercises[0].last).toEqual({ kind: 'different_unit' })
    expect(summary.bests).toEqual([])
  })

  it('treats an unrecorded legacy unit as different from an explicit total', () => {
    const prev = session('prev', LAST_WEEK, 50)
    const today = session('today', WED, 50)
    const summary = build(today, [set(today, 'bench', 200, 10)], {
      sessions: [prev],
      sets: [set(prev, 'bench', 100, 10, { convention: null })],
    })
    expect(summary.exercises[0].last).toEqual({ kind: 'different_unit' })
    expect(summary.bests).toEqual([])
  })

  it('reads an old set by its frozen snapshot convention, never the exercise today', () => {
    const prev = session('prev', LAST_WEEK, 50, {
      exerciseSnapshot: [snap('db-press', 3, { loadConvention: 'per_dumbbell' })],
    })
    const today = session('today', WED, 50)
    const summary = buildWorkoutSummary({
      session: today,
      sets: [set(today, 'db-press', 80, 10)],
      exercises: new Map([
        [
          'db-press',
          exercise('db-press', { measurement: { loadConvention: 'total' } }),
        ],
      ]),
      otherSessions: [prev],
      otherSets: [set(prev, 'db-press', 40, 10, { convention: null })],
      activeProgram: null,
    })
    expect(summary.exercises[0].last).toEqual({ kind: 'different_unit' })
  })

  it('gives an exercise with mixed units today no comparison and no best', () => {
    const prev = session('prev', LAST_WEEK, 50)
    const today = session('today', WED, 50)
    const summary = build(
      today,
      [
        set(today, 'press', 100, 10),
        set(today, 'press', 50, 10, { convention: 'per_dumbbell' }),
      ],
      { sessions: [prev], sets: [set(prev, 'press', 50, 8)] },
    )
    expect(summary.exercises[0]).toMatchObject({
      convention: null,
      today: null,
      last: { kind: 'not_comparable' },
    })
    expect(summary.bests).toEqual([])
  })

  it('inverts assistance: less assistance is harder, trends up and is the best', () => {
    const prev = session('prev', LAST_WEEK, 50)
    const today = session('today', WED, 50)
    const assist = { convention: 'assistance' as const }
    const summary = build(
      today,
      [
        set(today, 'dip', 40, 8, assist),
        set(today, 'dip', 50, 10, assist),
      ],
      {
        sessions: [prev],
        sets: [set(prev, 'dip', 50, 8, assist), set(prev, 'dip', 60, 10, assist)],
      },
    )
    const row = summary.exercises[0]
    expect(row.today).toMatchObject({ weightLbs: 40, reps: 8 })
    expect(row.last).toMatchObject({
      kind: 'compared',
      top: { weightLbs: 50, reps: 8 },
      trend: 'up',
    })
    expect(summary.bests[0]).toMatchObject({ kind: 'heaviest', previous: 50 })
    expect(bestTitle(summary.bests[0])).toBe('Least assistance so far')
    expect(bestPrevious(summary.bests[0])).toBe('was 50 lb assist')
  })

  it('trends down when assistance went up', () => {
    const prev = session('prev', LAST_WEEK, 50)
    const today = session('today', WED, 50)
    const assist = { convention: 'assistance' as const }
    const summary = build(today, [set(today, 'dip', 60, 10, assist)], {
      sessions: [prev],
      sets: [set(prev, 'dip', 50, 8, assist)],
    })
    expect(summary.exercises[0].last).toMatchObject({ trend: 'down' })
    expect(summary.bests).toEqual([])
  })

  it('words a bodyweight rep best at zero added load as "at bodyweight"', () => {
    const prev = session('prev', LAST_WEEK, 50)
    const today = session('today', WED, 50)
    const bw = { convention: 'bodyweight' as const }
    const summary = build(today, [set(today, 'pullup', 0, 12, bw)], {
      sessions: [prev],
      sets: [set(prev, 'pullup', 0, 10, bw)],
    })
    expect(bestTitle(summary.bests[0])).toBe('Most reps at bodyweight')
    expect(formatTopSet(summary.bests[0].set)).toBe('BW × 12')
  })

  it('ignores warm-up sets for top sets, history and bests', () => {
    const prev = session('prev', LAST_WEEK, 50)
    const today = session('today', WED, 50)
    const summary = build(
      today,
      [
        set(today, 'squat', 315, 1, { kind: 'warmup' }),
        set(today, 'squat', 225, 5),
      ],
      {
        sessions: [prev],
        sets: [
          // A heavier warm-up single in history must not block a best.
          set(prev, 'squat', 300, 1, { kind: 'warmup' }),
          set(prev, 'squat', 215, 5),
        ],
      },
    )
    expect(summary.exercises[0]).toMatchObject({
      workingSets: 1,
      today: { weightLbs: 225, reps: 5 },
      last: { kind: 'compared', top: { weightLbs: 215, reps: 5 } },
    })
    expect(summary.bests[0]).toMatchObject({ kind: 'heaviest', previous: 215 })
  })

  it('treats an exercise with only warm-ups earlier as first time', () => {
    const prev = session('prev', LAST_WEEK, 50)
    const today = session('today', WED, 50)
    const summary = build(today, [set(today, 'squat', 225, 5)], {
      sessions: [prev],
      sets: [set(prev, 'squat', 135, 5, { kind: 'warmup' })],
    })
    expect(summary.exercises[0].last.kind).toBe('first_time')
    expect(summary.bests).toEqual([])
  })
})

describe('buildWorkoutSummary — this week', () => {
  it('counts direct working sets for muscles trained today, across this ISO week', () => {
    const lastWeek = session('lw', LAST_WEEK, 50)
    const monday = session('mon', MON, 50)
    const notDone = session('open', MON + 120 * MIN, 0, { completedAt: null })
    const today = session('today', WED, 50)
    const exercises = new Map<string, Exercise>([
      ['bench', exercise('bench', { primaryMuscle: 'chest', secondaryMuscles: ['triceps'] })],
      ['pushdown', exercise('pushdown', { primaryMuscle: 'triceps' })],
      ['row', exercise('row', { primaryMuscle: 'back' })],
    ])
    const summary = buildWorkoutSummary({
      session: today,
      sets: [
        set(today, 'bench', 185, 8),
        set(today, 'bench', 185, 8),
        set(today, 'bench', 95, 8, { kind: 'warmup' }),
      ],
      exercises,
      otherSessions: [lastWeek, monday, notDone],
      otherSets: [
        set(lastWeek, 'bench', 185, 8),
        set(monday, 'bench', 175, 8),
        set(monday, 'pushdown', 60, 12),
        set(monday, 'row', 120, 10),
        set(notDone, 'bench', 185, 8),
      ],
      activeProgram: null,
    })
    // Triceps got only secondary credit today, so it is not listed.
    expect(summary.weekly).toEqual([{ muscle: 'chest', today: 2, week: 3 }])
  })
})

describe('buildWorkoutSummary — next up', () => {
  const templates = [
    { id: 'a', programId: 'p', name: 'Push A', order: 0 },
    { id: 'b', programId: 'p', name: 'Pull A', order: 1 },
    { id: 'c', programId: 'p', name: 'Legs', order: 2 },
  ]

  it('suggests the next template in rotation, wrapping at the end', () => {
    const first = session('s1', WED, 30, { sessionTemplateId: 'a', programId: 'p' })
    expect(
      build(first, [set(first, 'x', 1, 1)], undefined, {
        activeProgram: { id: 'p', templates },
      }).nextUp,
    ).toEqual({ templateId: 'b', name: 'Pull A' })

    const last = session('s2', WED, 30, { sessionTemplateId: 'c', programId: 'p' })
    expect(
      build(last, [set(last, 'x', 1, 1)], undefined, {
        activeProgram: { id: 'p', templates: templates.slice().reverse() },
      }).nextUp,
    ).toEqual({ templateId: 'a', name: 'Push A' })
  })

  it('has no next up outside the active program', () => {
    const other = session('s3', WED, 30, { sessionTemplateId: 'a', programId: 'q' })
    expect(
      build(other, [set(other, 'x', 1, 1)], undefined, {
        activeProgram: { id: 'p', templates },
      }).nextUp,
    ).toBeNull()
    const freestyle = session('s4', WED, 30)
    expect(build(freestyle, [set(freestyle, 'x', 1, 1)]).nextUp).toBeNull()
  })
})
