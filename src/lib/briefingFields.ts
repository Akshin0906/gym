// Shared by the app and the cloud worker. Older backups, cached rows and
// publish receipts can carry these retired fields. Keep training evidence,
// user-entered check-ins and release metadata intact.
const RETIRED_SECTION_FIELDS = ['ouraRecovery', 'recoveryStatus']
const RETIRED_SUMMARY_FIELDS = [
  'usedOura',
  'ouraObservedAt',
  'recoveryStatus',
  'recoveryFingerprint',
  'recoveryFreshnessPolicy',
  'recoveryEvaluationDate',
  'recoveryReadinessDay',
  'recoverySleepDay',
]

function withoutRetiredFields<T>(value: T, fields: readonly string[]): T {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !fields.some((key) => Object.hasOwn(value, key))
  ) {
    return value
  }
  const copy = { ...value }
  for (const key of fields) Reflect.deleteProperty(copy, key)
  return copy
}

export function sanitizeBriefingSections<T>(sections: T): T {
  return withoutRetiredFields(sections, RETIRED_SECTION_FIELDS)
}

export function sanitizeBriefingInputSummary<T>(summary: T): T {
  const clean = withoutRetiredFields(summary, RETIRED_SUMMARY_FIELDS)
  if (clean === null || typeof clean !== 'object') return clean

  // The old supervisor used recovery: for wearable readings only. The
  // athlete's own pre-workout response uses subjective-state:.
  let result = clean
  for (const key of ['supportingEvidenceIds', 'contradictingEvidenceIds']) {
    const ids = (clean as Record<string, unknown>)[key]
    if (!Array.isArray(ids)) continue
    const kept = ids.filter((id) => typeof id !== 'string' || !id.startsWith('recovery:'))
    if (kept.length !== ids.length) result = { ...result, [key]: kept }
  }
  return result
}

export function sanitizeBriefing<T extends {
  sections?: unknown
  inputSummary?: unknown
}>(row: T): T {
  const sections = sanitizeBriefingSections(row.sections)
  const inputSummary = sanitizeBriefingInputSummary(row.inputSummary)
  if (sections === row.sections && inputSummary === row.inputSummary) return row
  return { ...row, sections, inputSummary }
}
