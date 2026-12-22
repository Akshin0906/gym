import { normalizedExerciseName } from '../lib/exerciseName'
import {
  isLoadConvention,
  resolveSetDumbbellCount,
  resolveSetLoadConvention,
} from '../lib/measurement'
import type {
  DumbbellCount,
  Exercise,
  ExerciseMeasurement,
  LoadConvention,
  LoggedSet,
  SessionExerciseSnapshot,
  WorkoutSession,
} from './types'

// What a stock exercise ships with: the unit, and for a dumbbell exercise how
// many dumbbells one logged number is multiplied by for volume.
export type StockMeasurement =
  | { loadConvention: 'total' }
  | { loadConvention: 'per_dumbbell'; dumbbellCount: DumbbellCount }

const TOTAL = { loadConvention: 'total' } as const
// A pair, or one dumbbell per arm with reps logged per arm (Single-Arm
// Dumbbell Row, Concentration Curl): either way two dumbbells' worth of work.
const DUMBBELL_PAIR = { loadConvention: 'per_dumbbell', dumbbellCount: 2 } as const
// One dumbbell held in both hands.
const SINGLE_DUMBBELL = { loadConvention: 'per_dumbbell', dumbbellCount: 1 } as const

// What the logged number means for each stock exercise, assigned only where
// the implement is fixed by the name. A dumbbell number is ONE dumbbell, with
// the number of dumbbells recorded beside it; a barbell, machine or cable
// number is the total weight in pounds (for a machine, the stack weight).
// `null` marks a stock exercise whose implement the name does not settle,
// which is left unrecorded on purpose.
//
// Every seed exercise must appear here exactly once, and every dumbbell entry
// must carry a count; a test enforces both.
export const STOCK_LOAD_CONVENTIONS: Readonly<
  Record<string, StockMeasurement | null>
> = {
  // Dumbbell: the number is one dumbbell.
  'Dumbbell Bench Press': DUMBBELL_PAIR,
  'Incline Dumbbell Press': DUMBBELL_PAIR,
  'Decline Dumbbell Press': DUMBBELL_PAIR,
  'Single-Arm Dumbbell Row': DUMBBELL_PAIR,
  'Seated Dumbbell Press': DUMBBELL_PAIR,
  'Arnold Press': DUMBBELL_PAIR,
  'Dumbbell Lateral Raise': DUMBBELL_PAIR,
  'Dumbbell Rear Delt Fly': DUMBBELL_PAIR,
  'Front Raise (Dumbbell)': DUMBBELL_PAIR,
  'Dumbbell Curl': DUMBBELL_PAIR,
  'Hammer Curl': DUMBBELL_PAIR,
  'Incline Dumbbell Curl': DUMBBELL_PAIR,
  'Concentration Curl': DUMBBELL_PAIR,
  'Overhead Tricep Extension (Dumbbell)': SINGLE_DUMBBELL,
  'Dumbbell Shrug': DUMBBELL_PAIR,

  // Barbell: the number is the total on the bar.
  'Barbell Bench Press': TOTAL,
  'Incline Barbell Bench Press': TOTAL,
  'Barbell Row': TOTAL,
  'Pendlay Row': TOTAL,
  'T-Bar Row': TOTAL,
  'Overhead Press (Barbell)': TOTAL,
  'Barbell Curl': TOTAL,
  'Close-Grip Bench Press': TOTAL,
  'Wrist Curl (Barbell)': TOTAL,
  'Reverse Wrist Curl (Barbell)': TOTAL,
  'Barbell Back Squat': TOTAL,
  'Front Squat': TOTAL,
  'Good Morning': TOTAL,
  'Hip Thrust (Barbell)': TOTAL,
  'Sumo Deadlift': TOTAL,
  'Barbell Shrug': TOTAL,

  // Machine or cable: the number is the stack weight in pounds.
  'Machine Chest Press': TOTAL,
  'Cable Fly': TOTAL,
  'Pec Deck': TOTAL,
  'Lat Pulldown': TOTAL,
  'Neutral-Grip Lat Pulldown': TOTAL,
  'Seated Cable Row': TOTAL,
  'Chest-Supported Row (Machine)': TOTAL,
  'Straight-Arm Pulldown': TOTAL,
  'Machine Shoulder Press': TOTAL,
  'Cable Lateral Raise': TOTAL,
  'Machine Lateral Raise': TOTAL,
  'Reverse Pec Deck': TOTAL,
  'Cable Face Pull': TOTAL,
  'Cable Curl': TOTAL,
  'Cable Tricep Pushdown': TOTAL,
  'Rope Pushdown': TOTAL,
  'Overhead Tricep Extension (Rope)': TOTAL,
  'Single-Arm Reverse Pushdown': TOTAL,
  'Leg Press': TOTAL,
  'Hack Squat (Machine)': TOTAL,
  'Leg Extension': TOTAL,
  'Seated Leg Curl': TOTAL,
  'Lying Leg Curl': TOTAL,
  'Cable Glute Kickback': TOTAL,
  'Standing Calf Raise': TOTAL,
  'Seated Calf Raise': TOTAL,
  'Leg Press Calf Raise': TOTAL,
  'Cable Crunch': TOTAL,
  'Machine Crunch': TOTAL,

  // The name does not say which implement was used.
  'Preacher Curl': null,
  'Skull Crusher': null,
  'Bulgarian Split Squat': null,
  'Walking Lunge': null,
  'Romanian Deadlift': null,
  'Stiff-Leg Deadlift': null,
  'Weighted Decline Sit-Up': null,
}

const BY_NORMALIZED_NAME: ReadonlyMap<string, StockMeasurement> = new Map(
  Object.entries(STOCK_LOAD_CONVENTIONS).flatMap(([name, measurement]) =>
    measurement === null
      ? []
      : [[normalizedExerciseName(name), measurement] as const],
  ),
)

// What a stock exercise ships with, or undefined when it ships without a unit.
// A fresh copy each time, so a caller cannot mutate the table.
export function stockMeasurement(name: string): ExerciseMeasurement | undefined {
  const measurement = BY_NORMALIZED_NAME.get(normalizedExerciseName(name))
  return measurement === undefined ? undefined : { ...measurement }
}

// The unit a stock exercise ships with, or undefined when it ships without one.
export function stockLoadConvention(name: string): LoadConvention | undefined {
  return BY_NORMALIZED_NAME.get(normalizedExerciseName(name))?.loadConvention
}

// The dumbbell count a stock exercise ships with, or undefined when it is not
// a dumbbell exercise.
export function stockDumbbellCount(name: string): DumbbellCount | undefined {
  const measurement = BY_NORMALIZED_NAME.get(normalizedExerciseName(name))
  return measurement?.loadConvention === 'per_dumbbell'
    ? measurement.dumbbellCount
    : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// What the shared rule does to one exercise row, or null when the row must be
// left alone. Two cases qualify, both only for a stock entry (not custom,
// still carrying its stock name):
// - untouched: no unit recorded (absent or `unknown`). It gets the stock unit,
//   and dumbbell count where there is one, and `relabelUnknown` is true: its
//   history that reads as `unknown` is relabelled.
// - a stock dumbbell exercise already recorded `per_dumbbell` with no count
//   (labelled before counts existed). It gets the stock count only, and only
//   its per-dumbbell history with no count gains that count.
// Any other recorded unit, or a count already present, is the user's choice;
// a renamed or created exercise is the user's exercise. Malformed rows are
// skipped, never thrown on.
export interface StockMeasurementAssignment {
  measurement: ExerciseMeasurement
  relabelUnknown: boolean
}

export function stockMeasurementToAssign(
  row: unknown,
): StockMeasurementAssignment | null {
  if (!isRecord(row)) return null
  if (typeof row.id !== 'string' || typeof row.name !== 'string') return null
  if (row.isCustom !== false) return null
  const stock = stockMeasurement(row.name)
  if (stock === undefined) return null
  const measurement = row.measurement
  if (measurement === undefined) {
    if (row.stockLoadCleared === true) return null
    return { measurement: stock, relabelUnknown: true }
  }
  if (!isRecord(measurement)) return null
  const keys = Object.keys(measurement)
  if (keys.length !== 1 || keys[0] !== 'loadConvention') return null
  if (measurement.loadConvention === 'unknown') {
    return { measurement: stock, relabelUnknown: true }
  }
  if (
    measurement.loadConvention === 'per_dumbbell' &&
    stock.loadConvention === 'per_dumbbell'
  ) {
    return { measurement: stock, relabelUnknown: false }
  }
  return null
}

// The convention the rule assigns to an untouched stock row, or null when the
// row is not untouched stock (see stockMeasurementToAssign).
export function stockLoadConventionToAssign(row: unknown): LoadConvention | null {
  const assignment = stockMeasurementToAssign(row)
  return assignment?.relabelUnknown ? assignment.measurement.loadConvention : null
}

export interface StockLoadLabelInput {
  exercises: readonly Exercise[]
  sessions: readonly WorkoutSession[]
  sets: readonly LoggedSet[]
}

// Only the rows that change, each a copy differing from its original only in
// the fields named: `measurement` on an exercise; `loadConvention` and
// `dumbbellCount` on a set or on a session's snapshot row. Empty when there is
// nothing to do.
export interface StockLoadLabelChanges {
  exercises: Exercise[]
  sessions: WorkoutSession[]
  sets: LoggedSet[]
}

export function hasStockLoadLabelChanges(changes: StockLoadLabelChanges): boolean {
  return (
    changes.exercises.length > 0 ||
    changes.sessions.length > 0 ||
    changes.sets.length > 0
  )
}

// Give stock exercises their unit and dumbbell count, and bring the history
// recorded against them in line. Shared by the Dexie upgrade and by backup and
// cloud restore, so an older payload cannot bring unlabelled stock data back
// after the one-time upgrade.
//
// History changes only for the exercises this call assigns (see
// stockMeasurementToAssign), judged against each session's ORIGINAL snapshot
// row so a set that inherits a recorded unit or count is never rewritten:
// - for an untouched exercise, a set whose `resolveSetLoadConvention(set, its
//   snapshot row)` is `unknown`, and a snapshot row whose own `loadConvention`
//   is absent or `unknown`, get the stock unit plus the stock count where
//   there is one;
// - for a stock dumbbell exercise (either case), a snapshot row recorded
//   `per_dumbbell` with no count gets the stock count, and so does a set that
//   itself recorded `per_dumbbell` and has no count of its own or from its
//   snapshot row. A set that reads `per_dumbbell` only through its snapshot
//   row gains the count through that row, so a count never sits on a row
//   whose own unit is not `per_dumbbell`.
// A row that already holds a count, a row recorded in any other unit, a set
// whose session is missing, and a set whose own `loadConvention` holds an
// unrecognised value are all left alone. Running it again finds nothing to
// do, because every assigned exercise now carries a unit and count.
export function stockLoadLabelChanges(
  input: StockLoadLabelInput,
): StockLoadLabelChanges {
  const assigned = new Map<string, StockMeasurementAssignment>()
  const exercises: Exercise[] = []
  for (const row of asArray(input.exercises)) {
    const assignment = stockMeasurementToAssign(row)
    if (assignment === null) continue
    const exercise = row as Exercise
    assigned.set(exercise.id, assignment)
    exercises.push({ ...exercise, measurement: { ...assignment.measurement } })
  }
  if (assigned.size === 0) return { exercises, sessions: [], sets: [] }

  // Snapshot rows for the assigned exercises, as they were before any rewrite.
  const originalSnapshots = new Map<string, Map<string, SessionExerciseSnapshot>>()
  const sessions: WorkoutSession[] = []
  for (const session of asArray(input.sessions)) {
    if (!isRecord(session) || typeof session.id !== 'string') continue
    const snapshot = session.exerciseSnapshot
    if (!Array.isArray(snapshot)) continue
    const rowsForSession = new Map<string, SessionExerciseSnapshot>()
    let changed = false
    const rewritten = snapshot.map((item: unknown) => {
      if (!isRecord(item) || typeof item.exerciseId !== 'string') return item
      const assignment = assigned.get(item.exerciseId)
      if (assignment === undefined) return item
      if (!rowsForSession.has(item.exerciseId)) {
        rowsForSession.set(item.exerciseId, item as unknown as SessionExerciseSnapshot)
      }
      if (item.dumbbellCount !== undefined) return item
      const { measurement } = assignment
      if (
        assignment.relabelUnknown &&
        (item.loadConvention === undefined || item.loadConvention === 'unknown')
      ) {
        changed = true
        return { ...item, ...measurement }
      }
      if (
        measurement.dumbbellCount !== undefined &&
        item.loadConvention === 'per_dumbbell'
      ) {
        changed = true
        return { ...item, dumbbellCount: measurement.dumbbellCount }
      }
      return item
    })
    if (rowsForSession.size > 0) originalSnapshots.set(session.id, rowsForSession)
    if (changed) {
      sessions.push({
        ...(session as unknown as WorkoutSession),
        exerciseSnapshot: rewritten as SessionExerciseSnapshot[],
      })
    }
  }

  const sessionIds = new Set<string>()
  for (const session of asArray(input.sessions)) {
    if (isRecord(session) && typeof session.id === 'string') {
      sessionIds.add(session.id)
    }
  }

  const sets: LoggedSet[] = []
  for (const set of asArray(input.sets)) {
    if (!isRecord(set) || typeof set.id !== 'string') continue
    if (typeof set.exerciseId !== 'string') continue
    const assignment = assigned.get(set.exerciseId)
    if (assignment === undefined) continue
    if (typeof set.workoutSessionId !== 'string') continue
    if (!sessionIds.has(set.workoutSessionId)) continue
    if (set.loadConvention !== undefined && !isLoadConvention(set.loadConvention)) {
      continue
    }
    if (set.dumbbellCount !== undefined) continue
    const snapshotRow = originalSnapshots
      .get(set.workoutSessionId)
      ?.get(set.exerciseId)
    const original = set as unknown as LoggedSet
    const { measurement } = assignment
    const reads = resolveSetLoadConvention(original, snapshotRow)
    if (assignment.relabelUnknown && reads === 'unknown') {
      sets.push({ ...original, ...measurement })
      continue
    }
    if (
      measurement.dumbbellCount !== undefined &&
      original.loadConvention === 'per_dumbbell' &&
      resolveSetDumbbellCount(original, snapshotRow) === undefined
    ) {
      sets.push({ ...original, dumbbellCount: measurement.dumbbellCount })
    }
  }

  return { exercises, sessions, sets }
}

function asArray<T>(value: readonly T[]): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

// Apply a change list to whole tables by id, keeping order and every untouched
// row as the same object. Used by the import path, which holds whole tables.
export function withStockLoadLabels(data: StockLoadLabelInput): {
  changes: StockLoadLabelChanges
  exercises: Exercise[]
  sessions: WorkoutSession[]
  sets: LoggedSet[]
} {
  const changes = stockLoadLabelChanges(data)
  return {
    changes,
    exercises: replaceById(data.exercises, changes.exercises),
    sessions: replaceById(data.sessions, changes.sessions),
    sets: replaceById(data.sets, changes.sets),
  }
}

function replaceById<T extends { id: string }>(rows: readonly T[], changed: T[]): T[] {
  if (changed.length === 0) return rows.slice()
  const byId = new Map(changed.map((row) => [row.id, row]))
  return rows.map((row) => byId.get(row.id) ?? row)
}
