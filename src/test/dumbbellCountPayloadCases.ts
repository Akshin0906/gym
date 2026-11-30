// The dumbbell-count payload cases that BOTH snapshot validators must agree
// on: backup import in src/db/repositories/exportImport.ts and the cloud
// snapshot validator in functions/api/cloud/[[path]].ts. A disagreement would
// make every upload of such data fail (or let the mirror hold data a restore
// then rejects), so each suite builds its own valid row and merges `fields`
// into it, from this one list.
//
// `fields` are merged into an exercise's `measurement`, into one session
// snapshot row, or into one logged set. `null` in `fields` means "remove this
// key" (JSON cannot carry undefined).

export type DumbbellCountCaseTarget = 'exercise' | 'snapshot' | 'set'

export interface DumbbellCountPayloadCase {
  name: string
  target: DumbbellCountCaseTarget
  fields: Record<string, unknown>
  accepted: boolean
}

export const DUMBBELL_COUNT_PAYLOAD_CASES: readonly DumbbellCountPayloadCase[] = [
  // Exercise measurement.
  {
    name: 'an exercise counting a pair of dumbbells',
    target: 'exercise',
    fields: { loadConvention: 'per_dumbbell', dumbbellCount: 2 },
    accepted: true,
  },
  {
    name: 'an exercise counting a single dumbbell',
    target: 'exercise',
    fields: { loadConvention: 'per_dumbbell', dumbbellCount: 1 },
    accepted: true,
  },
  {
    name: 'a per-dumbbell exercise with no count (older data)',
    target: 'exercise',
    fields: { loadConvention: 'per_dumbbell' },
    accepted: true,
  },
  {
    name: 'an exercise count without per_dumbbell',
    target: 'exercise',
    fields: { loadConvention: 'total', dumbbellCount: 2 },
    accepted: false,
  },
  {
    name: 'an exercise count of 3',
    target: 'exercise',
    fields: { loadConvention: 'per_dumbbell', dumbbellCount: 3 },
    accepted: false,
  },
  {
    name: 'an exercise count given as a string',
    target: 'exercise',
    fields: { loadConvention: 'per_dumbbell', dumbbellCount: '2' },
    accepted: false,
  },
  {
    name: 'an exercise count with no loadConvention',
    target: 'exercise',
    fields: { loadConvention: null, dumbbellCount: 2 },
    accepted: false,
  },
  {
    name: 'an exercise measurement with another extra field beside the count',
    target: 'exercise',
    fields: { loadConvention: 'per_dumbbell', dumbbellCount: 2, hands: 2 },
    accepted: false,
  },

  // Session snapshot (plan) row.
  {
    name: 'a plan row counting a pair of dumbbells',
    target: 'snapshot',
    fields: { loadConvention: 'per_dumbbell', dumbbellCount: 2 },
    accepted: true,
  },
  {
    name: 'a per-dumbbell plan row with no count (older data)',
    target: 'snapshot',
    fields: { loadConvention: 'per_dumbbell' },
    accepted: true,
  },
  {
    name: 'a plan row count without per_dumbbell',
    target: 'snapshot',
    fields: { loadConvention: 'total', dumbbellCount: 1 },
    accepted: false,
  },
  {
    name: 'a plan row count with no loadConvention',
    target: 'snapshot',
    fields: { loadConvention: null, dumbbellCount: 2 },
    accepted: false,
  },
  {
    name: 'a plan row count of 3',
    target: 'snapshot',
    fields: { loadConvention: 'per_dumbbell', dumbbellCount: 3 },
    accepted: false,
  },

  // Logged set.
  {
    name: 'a set counting a pair of dumbbells',
    target: 'set',
    fields: { loadConvention: 'per_dumbbell', dumbbellCount: 2 },
    accepted: true,
  },
  {
    name: 'a set counting a single dumbbell',
    target: 'set',
    fields: { loadConvention: 'per_dumbbell', dumbbellCount: 1 },
    accepted: true,
  },
  {
    name: 'a per-dumbbell set with no count (older data)',
    target: 'set',
    fields: { loadConvention: 'per_dumbbell' },
    accepted: true,
  },
  {
    name: 'a set count without per_dumbbell',
    target: 'set',
    fields: { loadConvention: 'total', dumbbellCount: 2 },
    accepted: false,
  },
  {
    name: 'a set count beside an explicit unknown',
    target: 'set',
    fields: { loadConvention: 'unknown', dumbbellCount: 2 },
    accepted: false,
  },
  {
    name: 'a set count with no loadConvention of its own',
    target: 'set',
    fields: { loadConvention: null, dumbbellCount: 2 },
    accepted: false,
  },
  {
    name: 'a set count of 0',
    target: 'set',
    fields: { loadConvention: 'per_dumbbell', dumbbellCount: 0 },
    accepted: false,
  },
  {
    name: 'a set count of 1.5',
    target: 'set',
    fields: { loadConvention: 'per_dumbbell', dumbbellCount: 1.5 },
    accepted: false,
  },
]

// Merge `fields` into a row, removing keys whose value is null.
export function withCaseFields<T extends Record<string, unknown>>(
  row: T,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...row }
  for (const [key, value] of Object.entries(fields)) {
    if (value === null) delete next[key]
    else next[key] = value
  }
  return next
}
