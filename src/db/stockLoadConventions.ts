import { normalizedExerciseName } from '../lib/exerciseName'
import { isLoadConvention, resolveSetLoadConvention } from '../lib/measurement'
import type {
  Exercise,
  LoadConvention,
  LoggedSet,
  SessionExerciseSnapshot,
  WorkoutSession,
} from './types'

// What the logged number means for each stock exercise, assigned only where
// the implement is fixed by the name. A dumbbell number is ONE dumbbell; a
// barbell, machine or cable number is the total weight in pounds (for a
// machine, the stack weight). `null` marks a stock exercise whose implement the
// name does not settle, which is left unrecorded on purpose.
//
// Every seed exercise must appear here exactly once; a test enforces it.
export const STOCK_LOAD_CONVENTIONS: Readonly<
  Record<string, Extract<LoadConvention, 'total' | 'per_dumbbell'> | null>
> = {
  // Dumbbell: the number is one dumbbell.
  'Dumbbell Bench Press': 'per_dumbbell',
  'Incline Dumbbell Press': 'per_dumbbell',
  'Decline Dumbbell Press': 'per_dumbbell',
  'Single-Arm Dumbbell Row': 'per_dumbbell',
  'Seated Dumbbell Press': 'per_dumbbell',
  'Arnold Press': 'per_dumbbell',
  'Dumbbell Lateral Raise': 'per_dumbbell',
  'Dumbbell Rear Delt Fly': 'per_dumbbell',
  'Front Raise (Dumbbell)': 'per_dumbbell',
  'Dumbbell Curl': 'per_dumbbell',
  'Hammer Curl': 'per_dumbbell',
  'Incline Dumbbell Curl': 'per_dumbbell',
  'Concentration Curl': 'per_dumbbell',
  'Overhead Tricep Extension (Dumbbell)': 'per_dumbbell',
  'Dumbbell Shrug': 'per_dumbbell',

  // Barbell: the number is the total on the bar.
  'Barbell Bench Press': 'total',
  'Incline Barbell Bench Press': 'total',
  'Barbell Row': 'total',
  'Pendlay Row': 'total',
  'T-Bar Row': 'total',
  'Overhead Press (Barbell)': 'total',
  'Barbell Curl': 'total',
  'Close-Grip Bench Press': 'total',
  'Wrist Curl (Barbell)': 'total',
  'Reverse Wrist Curl (Barbell)': 'total',
  'Barbell Back Squat': 'total',
  'Front Squat': 'total',
  'Good Morning': 'total',
  'Hip Thrust (Barbell)': 'total',
  'Sumo Deadlift': 'total',
  'Barbell Shrug': 'total',

  // Machine or cable: the number is the stack weight in pounds.
  'Machine Chest Press': 'total',
  'Cable Fly': 'total',
  'Pec Deck': 'total',
  'Lat Pulldown': 'total',
  'Neutral-Grip Lat Pulldown': 'total',
  'Seated Cable Row': 'total',
  'Chest-Supported Row (Machine)': 'total',
  'Straight-Arm Pulldown': 'total',
  'Machine Shoulder Press': 'total',
  'Cable Lateral Raise': 'total',
  'Machine Lateral Raise': 'total',
  'Reverse Pec Deck': 'total',
  'Cable Face Pull': 'total',
  'Cable Curl': 'total',
  'Cable Tricep Pushdown': 'total',
  'Rope Pushdown': 'total',
  'Overhead Tricep Extension (Rope)': 'total',
  'Single-Arm Reverse Pushdown': 'total',
  'Leg Press': 'total',
  'Hack Squat (Machine)': 'total',
  'Leg Extension': 'total',
  'Seated Leg Curl': 'total',
  'Lying Leg Curl': 'total',
  'Cable Glute Kickback': 'total',
  'Standing Calf Raise': 'total',
  'Seated Calf Raise': 'total',
  'Leg Press Calf Raise': 'total',
  'Cable Crunch': 'total',
  'Machine Crunch': 'total',

  // The name does not say which implement was used.
  'Preacher Curl': null,
  'Skull Crusher': null,
  'Bulgarian Split Squat': null,
  'Walking Lunge': null,
  'Romanian Deadlift': null,
  'Stiff-Leg Deadlift': null,
  'Weighted Decline Sit-Up': null,
}

const BY_NORMALIZED_NAME: ReadonlyMap<string, LoadConvention> = new Map(
  Object.entries(STOCK_LOAD_CONVENTIONS).flatMap(([name, convention]) =>
    convention === null
      ? []
      : [[normalizedExerciseName(name), convention] as const],
  ),
)

// The unit a stock exercise ships with, or undefined when it ships without one.
export function stockLoadConvention(name: string): LoadConvention | undefined {
  return BY_NORMALIZED_NAME.get(normalizedExerciseName(name))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// The convention to assign to this exercise row, or null when the row must be
// left alone. Only the untouched stock entry qualifies: not custom, still
// carrying its stock name, and with no unit recorded (absent or `unknown`). Any
// other recorded unit is the user's choice; a renamed or created exercise is
// the user's exercise. Malformed rows are skipped, never thrown on.
export function stockLoadConventionToAssign(row: unknown): LoadConvention | null {
  if (!isRecord(row)) return null
  if (typeof row.id !== 'string' || typeof row.name !== 'string') return null
  if (row.isCustom !== false) return null
  const measurement = row.measurement
  if (measurement !== undefined) {
    if (!isRecord(measurement)) return null
    const keys = Object.keys(measurement)
    if (keys.length !== 1 || keys[0] !== 'loadConvention') return null
    if (measurement.loadConvention !== 'unknown') return null
  }
  return stockLoadConvention(row.name) ?? null
}

export interface StockLoadLabelInput {
  exercises: readonly Exercise[]
  sessions: readonly WorkoutSession[]
  sets: readonly LoggedSet[]
}

// Only the rows that change, each a copy differing from its original in the
// one field named: `measurement` on an exercise, `loadConvention` on a set or
// on a session's snapshot row. Empty when there is nothing to do.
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

// Give untouched stock exercises their unit, and relabel the history that was
// recorded against them without one. Shared by the Dexie upgrade and by backup
// and cloud restore, so an older payload cannot bring unlabelled stock data
// back after the one-time upgrade.
//
// History is relabelled only for the exercises this call labels, and only
// where it currently reads as `unknown`:
// - a logged set when `resolveSetLoadConvention(set, its session's snapshot
//   row)` is `unknown`, judged against the ORIGINAL snapshot row, so a set that
//   inherits a recorded unit from its session is never rewritten;
// - a snapshot row when its own `loadConvention` is absent or `unknown`.
// A set whose session is missing, or whose own `loadConvention` holds an
// unrecognised value, is skipped. Running it again finds nothing to do,
// because every labelled exercise now carries a recorded unit.
export function stockLoadLabelChanges(
  input: StockLoadLabelInput,
): StockLoadLabelChanges {
  const assigned = new Map<string, LoadConvention>()
  const exercises: Exercise[] = []
  for (const row of asArray(input.exercises)) {
    const convention = stockLoadConventionToAssign(row)
    if (convention === null) continue
    const exercise = row as Exercise
    assigned.set(exercise.id, convention)
    exercises.push({ ...exercise, measurement: { loadConvention: convention } })
  }
  if (assigned.size === 0) return { exercises, sessions: [], sets: [] }

  // Snapshot rows for the labelled exercises, as they were before any rewrite.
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
      const convention = assigned.get(item.exerciseId)
      if (convention === undefined) return item
      if (!rowsForSession.has(item.exerciseId)) {
        rowsForSession.set(item.exerciseId, item as unknown as SessionExerciseSnapshot)
      }
      if (item.loadConvention !== undefined && item.loadConvention !== 'unknown') {
        return item
      }
      changed = true
      return { ...item, loadConvention: convention }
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
    const convention = assigned.get(set.exerciseId)
    if (convention === undefined) continue
    if (typeof set.workoutSessionId !== 'string') continue
    if (!sessionIds.has(set.workoutSessionId)) continue
    if (set.loadConvention !== undefined && !isLoadConvention(set.loadConvention)) {
      continue
    }
    const snapshotRow = originalSnapshots
      .get(set.workoutSessionId)
      ?.get(set.exerciseId)
    const reads = resolveSetLoadConvention(set as unknown as LoggedSet, snapshotRow)
    if (reads !== 'unknown') continue
    sets.push({ ...(set as unknown as LoggedSet), loadConvention: convention })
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
