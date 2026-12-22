import {
  assignUniqueNormalizedNames,
  correctedStockExercise,
  db,
  LOCAL_ONLY_TABLE_NAMES,
} from '../schema'
import { parseCoachActionResultJson } from '../../lib/coachActionResult'
import { isAthleteProfile } from '../../lib/athleteProfile'
import { normalizedExerciseName } from '../../lib/exerciseName'
import {
  dumbbellCountFieldIsValid,
  isLoadConvention,
  isSetKind,
  isValidRepBounds,
} from '../../lib/measurement'
import { postWorkoutFeedbackValidationIssue } from '../../lib/postWorkoutFeedback'
import { preWorkoutCheckInValidationIssue } from '../../lib/preWorkoutCheckIn'
import { sanitizeBriefing } from '../../lib/briefingFields'
import { unfinishedWorkValidationIssue } from '../../lib/unfinishedWork'
import { weightValidationIssue } from './sessions'
import { AI_MEMORY_SETTINGS_ID } from './aiMemory'
import {
  hasStockLoadLabelChanges,
  stockDumbbellCount,
  stockLoadConvention,
  withStockLoadLabels,
} from '../stockLoadConventions'
import {
  announceDatasetReplaced,
  bumpLocalRevisionInTransaction,
  fenceMatches,
  markDatasetReplacedInTransaction,
  readLocalSyncStateInTransaction,
} from './syncState'
import type {
  SyncFence,
  AiMemorySettings,
  AiMemorySummary,
  AiNote,
  ChatActionReceipt,
  DailyBriefing,
  Exercise,
  LoggedSet,
  ProgramRow,
  PreWorkoutCheckInV1,
  Recommendation,
  SessionTemplate,
  TemplateExercise,
  WorkoutSession,
} from '../types'

// Bump whenever the exported table set changes. v4 added Coach action receipts.
const SCHEMA_VERSION = 4
const APP_VERSION = '0.1.0'
export const MAX_IMPORT_BYTES = 20_000_000
export const MAX_IMPORT_SIZE_LABEL = '20 MB'
export const MAX_IMPORT_ROWS_PER_TABLE = 100_000

export interface ExportPayload {
  schemaVersion: number
  exportedAt: number
  appVersion: string
  data: {
    exercises: Exercise[]
    programs: ProgramRow[]
    sessionTemplates: SessionTemplate[]
    templateExercises: TemplateExercise[]
    workoutSessions: WorkoutSession[]
    loggedSets: LoggedSet[]
    recommendations: Recommendation[]
    dailyBriefings: DailyBriefing[]
    aiMemorySettings: AiMemorySettings[]
    aiNotes: AiNote[]
    aiMemorySummaries: AiMemorySummary[]
    chatActionReceipts: ChatActionReceipt[]
  }
}

type ExportTableName = keyof ExportPayload['data']

// Export schema history intentionally differs from the Dexie version number:
// v1 was the original workout graph, v2 added recommendations and AI memory,
// v3 added daily briefings, and v4 added Coach action receipts.
const EXPORT_TABLE_INTRODUCED_IN: Readonly<Record<ExportTableName, number>> = {
  exercises: 1,
  programs: 1,
  sessionTemplates: 1,
  templateExercises: 1,
  workoutSessions: 1,
  loggedSets: 1,
  recommendations: 2,
  aiMemorySettings: 2,
  aiNotes: 2,
  aiMemorySummaries: 2,
  dailyBriefings: 3,
  chatActionReceipts: 4,
}

const EXPORT_TABLE_NAMES = Object.keys(
  EXPORT_TABLE_INTRODUCED_IN,
) as ExportTableName[]

// `normalizedName` is a local IndexedDB index, not user data. Keeping it out of
// exports and cloud snapshots means backup files and the mirror payload keep
// exactly the shape every existing consumer already validates.
function stripDerivedExerciseFields(row: Exercise): Exercise {
  if (row.normalizedName === undefined) return row
  const { normalizedName: _normalizedName, ...rest } = row
  return rest
}

export function assertExportTableCoverage(
  dexieTableNames: readonly string[],
  data: Readonly<Record<string, unknown>>,
): void {
  // Device-local bookkeeping tables are intentionally absent: they describe
  // this device's relationship to the mirror, not the user's training data.
  const missing = dexieTableNames.filter(
    (name) => !LOCAL_ONLY_TABLE_NAMES.has(name) && !(name in data),
  )
  if (missing.length > 0) {
    throw new Error(
      `Export payload is missing Dexie tables: ${missing.join(', ')}`,
    )
  }
}

export async function buildExportPayload(): Promise<ExportPayload> {
  return (await buildExportPayloadAtRevision()).payload
}

// Capture the payload and the local revision it reflects in a single read
// transaction. The uploader records this revision — not "now" — on success, so
// an edit committed while the request was in flight stays pending instead of
// being silently marked as mirrored.
export async function buildExportPayloadAtRevision(): Promise<{
  payload: ExportPayload
  capturedRevision: number
  baseUpdatedAt: number | null
  fence: SyncFence
}> {
  return db.transaction('r', db.tables, async () => {
    const state = await readLocalSyncStateInTransaction()
    return {
      payload: await collectExportPayload(),
      capturedRevision: state.localRevision,
      baseUpdatedAt: state.lastSyncedCloudUpdatedAt,
      // Captured in the same read transaction as the payload, so the identity
      // recorded on success is exactly the one the payload was taken under.
      fence: {
        datasetEpoch: state.datasetEpoch,
        authEpoch: state.authEpoch,
      },
    }
  })
}

async function collectExportPayload(): Promise<ExportPayload> {
  return db.transaction('r', db.tables, async () => {
    const data = {
      exercises: (await db.exercises.toArray()).map(stripDerivedExerciseFields),
      programs: await db.programs.toArray(),
      sessionTemplates: await db.sessionTemplates.toArray(),
      templateExercises: await db.templateExercises.toArray(),
      workoutSessions: await db.workoutSessions.toArray(),
      loggedSets: await db.loggedSets.toArray(),
      recommendations: await db.recommendations.toArray(),
      dailyBriefings: await db.dailyBriefings.toArray(),
      aiMemorySettings: await db.aiMemorySettings.toArray(),
      aiNotes: await db.aiNotes.toArray(),
      aiMemorySummaries: await db.aiMemorySummaries.toArray(),
      chatActionReceipts: await db.chatActionReceipts.toArray(),
    }
    assertExportTableCoverage(
      db.tables.map((table) => table.name),
      data,
    )
    return validatePayload({
      schemaVersion: SCHEMA_VERSION,
      exportedAt: Date.now(),
      appVersion: APP_VERSION,
      data,
    })
  })
}

export function downloadExport(payload: ExportPayload): void {
  const validated = validatePayload(payload)
  const json = JSON.stringify(validated, null, 2)
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const date = new Date(validated.exportedAt)
  const yyyy = date.getFullYear()
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  const a = document.createElement('a')
  a.href = url
  a.download = `workout-tracker-export-${yyyy}-${mm}-${dd}.json`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function isArrayOf(v: unknown, check: (x: unknown) => boolean): v is unknown[] {
  return Array.isArray(v) && v.every(check)
}

const MUSCLE_GROUPS = new Set([
  'chest',
  'back',
  'shoulders',
  'biceps',
  'triceps',
  'forearms',
  'quads',
  'hamstrings',
  'glutes',
  'calves',
  'abs',
  'traps',
])
const RECOMMENDATION_MODES = new Set([
  'push',
  'normal',
  'light',
  'deload',
  'rest',
])
const SUMMARY_TYPES = new Set(['two_week', 'four_month'])

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isNullableTimestamp(value: unknown): value is number | null {
  return value === null || (isFiniteNumber(value) && value >= 0)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function hasUniqueStrings(values: string[]): boolean {
  return new Set(values).size === values.length
}

function hasUniqueNumbers(values: number[]): boolean {
  return new Set(values).size === values.length
}

function isRealDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function isExercise(value: unknown): value is Exercise {
  if (!isObject(value) || !isNonEmptyString(value.id)) return false
  if (!isNonEmptyString(value.name) || !MUSCLE_GROUPS.has(String(value.primaryMuscle))) {
    return false
  }
  if (
    !isStringArray(value.secondaryMuscles) ||
    !value.secondaryMuscles.every((muscle) => MUSCLE_GROUPS.has(muscle)) ||
    !hasUniqueStrings(value.secondaryMuscles) ||
    value.secondaryMuscles.includes(String(value.primaryMuscle))
  ) {
    return false
  }
  if (value.stockLoadCleared !== undefined && value.stockLoadCleared !== true) {
    return false
  }
  if (
    value.measurement !== undefined &&
    !(
      isObject(value.measurement) &&
      Object.keys(value.measurement).every(
        (key) => key === 'loadConvention' || key === 'dumbbellCount',
      ) &&
      isLoadConvention(value.measurement.loadConvention) &&
      dumbbellCountFieldIsValid(value.measurement)
    )
  ) {
    return false
  }
  // `normalizedName` is derived local index state. Accept it when a payload
  // happens to carry it (older builds exported raw rows) but never require it.
  if (
    value.normalizedName !== undefined &&
    typeof value.normalizedName !== 'string'
  ) {
    return false
  }
  return (
    typeof value.notes === 'string' &&
    isPositiveInteger(value.defaultRestSeconds) &&
    value.defaultRestSeconds <= 3600 &&
    typeof value.isCustom === 'boolean' &&
    typeof value.hiddenFromLibrary === 'boolean' &&
    isFiniteNumber(value.createdAt) &&
    value.createdAt >= 0
  )
}

function isOptionalRepBounds(value: unknown): boolean {
  return value === undefined || value === null || isValidRepBounds(value)
}

function isOptionalWarmupSets(value: unknown): boolean {
  return (
    value === undefined ||
    (isNonNegativeInteger(value) && value <= 100)
  )
}

function isProgram(value: unknown): value is ProgramRow {
  return (
    isObject(value) &&
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.name) &&
    (value.isActive === 0 || value.isActive === 1) &&
    isFiniteNumber(value.createdAt) &&
    value.createdAt >= 0 &&
    isNullableTimestamp(value.archivedAt) &&
    !(value.isActive === 1 && value.archivedAt !== null)
  )
}

function isSessionTemplate(value: unknown): value is SessionTemplate {
  return (
    isObject(value) &&
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.programId) &&
    isNonEmptyString(value.name) &&
    isNonNegativeInteger(value.order)
  )
}

function isTemplateExercise(value: unknown): value is TemplateExercise {
  return (
    isObject(value) &&
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.sessionTemplateId) &&
    isNonEmptyString(value.exerciseId) &&
    isNonNegativeInteger(value.order) &&
    isPositiveInteger(value.targetSets) &&
    value.targetSets <= 100 &&
    isNonEmptyString(value.targetRepRange) &&
    isOptionalRepBounds(value.repBounds) &&
    isOptionalWarmupSets(value.warmupSets)
  )
}

function sessionSnapshotValidationIssue(value: unknown): string | null {
  if (!Array.isArray(value)) return 'exerciseSnapshot is not an array'
  const exerciseIds: string[] = []
  const orders: number[] = []
  for (const [index, item] of value.entries()) {
    const label = `exerciseSnapshot item ${index + 1}`
    if (!isObject(item)) return `${label} is not an object`
    if (!isNonEmptyString(item.exerciseId)) {
      return `${label} has an invalid exerciseId`
    }
    if (!isNonNegativeInteger(item.order)) {
      return `${label} has an invalid order`
    }
    if (!isNonNegativeInteger(item.targetSets) || item.targetSets > 100) {
      return `${label} has invalid targetSets`
    }
    if (typeof item.targetRepRange !== 'string') {
      return `${label} has an invalid targetRepRange`
    }
    if (!isOptionalRepBounds(item.repBounds)) {
      return `${label} has invalid repBounds`
    }
    if (!isOptionalWarmupSets(item.warmupSets)) {
      return `${label} has invalid warmupSets`
    }
    if (
      item.loadConvention !== undefined &&
      !isLoadConvention(item.loadConvention)
    ) {
      return `${label} has an invalid loadConvention`
    }
    if (!dumbbellCountFieldIsValid(item)) {
      return `${label} has an invalid dumbbellCount`
    }
    exerciseIds.push(item.exerciseId)
    orders.push(item.order)
  }
  if (!hasUniqueStrings(exerciseIds)) {
    return 'exerciseSnapshot contains a duplicate exercise'
  }
  if (!hasUniqueNumbers(orders)) {
    return 'exerciseSnapshot contains a duplicate order'
  }
  // Historical workout snapshots preserve their original sort positions.
  // Those positions can legitimately contain gaps after a workout was edited,
  // so require uniqueness without rewriting history into a dense sequence.
  return null
}

function workoutSessionValidationIssue(value: unknown): string | null {
  if (!isObject(value)) return 'row is not an object'
  if (!isNonEmptyString(value.id)) return 'id is invalid'
  if (!(value.sessionTemplateId === null || isNonEmptyString(value.sessionTemplateId))) {
    return 'sessionTemplateId is invalid'
  }
  if (!(value.programId === null || isNonEmptyString(value.programId))) {
    return 'programId is invalid'
  }
  if (!isNonEmptyString(value.name)) return 'name is invalid'
  if (!(value.programName === null || typeof value.programName === 'string')) {
    return 'programName is invalid'
  }
  const snapshotIssue = sessionSnapshotValidationIssue(value.exerciseSnapshot)
  if (snapshotIssue) return snapshotIssue
  if (!isFiniteNumber(value.startedAt) || value.startedAt < 0) {
    return 'startedAt is invalid'
  }
  if (!isNullableTimestamp(value.completedAt)) return 'completedAt is invalid'
  if (value.completedAt !== null && value.completedAt < value.startedAt) {
    return 'completedAt precedes startedAt'
  }
  if (
    value.preWorkoutCheckIn !== undefined &&
    value.preWorkoutCheckIn !== null
  ) {
    const checkInIssue = preWorkoutCheckInValidationIssue(
      value.preWorkoutCheckIn,
    )
    if (checkInIssue) return `preWorkoutCheckIn ${checkInIssue}`
    const checkIn = value.preWorkoutCheckIn as PreWorkoutCheckInV1
    if (checkIn.recordedAt < value.startedAt) {
      return 'preWorkoutCheckIn recordedAt precedes startedAt'
    }
    if (
      value.completedAt !== null &&
      checkIn.recordedAt > value.completedAt
    ) {
      return 'preWorkoutCheckIn recordedAt follows completedAt'
    }
  }
  const sliderValues = [value.sessionPlanned, value.sessionFeel]
  if (
    sliderValues.some(
      (slider) =>
        slider !== undefined &&
        slider !== null &&
        (!isPositiveInteger(slider) || slider > 5),
    )
  ) {
    return 'session feedback is outside the 1-5 range'
  }
  if (
    value.postWorkoutFeedback !== undefined &&
    value.postWorkoutFeedback !== null
  ) {
    if (value.completedAt === null) {
      return 'postWorkoutFeedback requires a completed session'
    }
    const feedbackIssue = postWorkoutFeedbackValidationIssue(
      value.postWorkoutFeedback,
    )
    if (feedbackIssue) return `postWorkoutFeedback ${feedbackIssue}`
  }
  if (value.unfinishedWork !== undefined && value.unfinishedWork !== null) {
    const issue = unfinishedWorkValidationIssue(value.unfinishedWork)
    if (issue) return `unfinishedWork ${issue}`
  }
  if (value.doneExerciseIds !== undefined) {
    if (!isStringArray(value.doneExerciseIds) || !hasUniqueStrings(value.doneExerciseIds)) {
      return 'doneExerciseIds is invalid or contains duplicates'
    }
  }
  return null
}

function isWorkoutSession(value: unknown): value is WorkoutSession {
  return workoutSessionValidationIssue(value) === null
}

function normalizeWorkoutSession(value: WorkoutSession): WorkoutSession {
  if (value.doneExerciseIds === undefined) return value
  const snapshotIds = new Set(value.exerciseSnapshot.map((item) => item.exerciseId))
  const doneExerciseIds = value.doneExerciseIds.filter((id) => snapshotIds.has(id))
  if (doneExerciseIds.length === value.doneExerciseIds.length) return value

  // The original exercise-swap flow could remove an unperformed exercise
  // without removing its derived completion/collapse marker. The marker is UI
  // state, not workout history, so discard only stale references in exports and
  // restored backups while preserving every exercise and logged set.
  return { ...value, doneExerciseIds }
}

function isLoggedSet(value: unknown): value is LoggedSet {
  if (!isObject(value)) return false
  if (value.setKind !== undefined && !isSetKind(value.setKind)) return false
  if (
    value.loadConvention !== undefined &&
    !isLoadConvention(value.loadConvention)
  ) {
    return false
  }
  if (!dumbbellCountFieldIsValid(value)) return false
  // Judged against the row's own convention. A bodyweight set with no added
  // weight and an unassisted rep on an assistance machine are legitimately 0;
  // every other convention — including the `unknown` that every legacy row
  // resolves to — still requires a positive load, so nothing that was rejected
  // before is accepted now. Negative and non-finite are always rejected.
  if (!isFiniteNumber(value.weightLbs)) return false
  const convention = isLoadConvention(value.loadConvention)
    ? value.loadConvention
    : 'unknown'
  if (weightValidationIssue(value.weightLbs, convention) !== null) return false
  return (
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.workoutSessionId) &&
    isNonEmptyString(value.exerciseId) &&
    isPositiveInteger(value.setNumber) &&
    isPositiveInteger(value.reps) &&
    (value.rpe === null ||
      (isFiniteNumber(value.rpe) && value.rpe >= 1 && value.rpe <= 10)) &&
    isFiniteNumber(value.loggedAt) &&
    value.loggedAt >= 0
  )
}

function isRecommendation(value: unknown): value is Recommendation {
  return (
    isObject(value) &&
    isNonEmptyString(value.id) &&
    isFiniteNumber(value.createdAt) &&
    value.createdAt >= 0 &&
    isNonEmptyString(value.headline) &&
    RECOMMENDATION_MODES.has(String(value.mode)) &&
    isStringArray(value.bullets) &&
    isNonEmptyString(value.model)
  )
}

function isDailyBriefing(value: unknown): value is DailyBriefing {
  if (
    !isObject(value) ||
    !isRealDate(value.briefingDate) ||
    !isFiniteNumber(value.createdAt) ||
    value.createdAt < 0 ||
    !isNonEmptyString(value.source) ||
    !isFiniteNumber(value.snapshotUpdatedAt) ||
    value.snapshotUpdatedAt < 0 ||
    !isNonEmptyString(value.headline) ||
    !RECOMMENDATION_MODES.has(String(value.mode)) ||
    !isNonEmptyString(value.model) ||
    !isObject(value.sections)
  ) {
    return false
  }
  const sections = value.sections
  return (
    isNonEmptyString(sections.todaysCall) &&
    isStringArray(sections.why) &&
    typeof sections.trainingTrend === 'string' &&
    isStringArray(sections.watchOuts)
  )
}

function isAiMemorySettings(value: unknown): value is AiMemorySettings {
  return (
    isObject(value) &&
    isNonEmptyString(value.id) &&
    typeof value.currentContext === 'string' &&
    (value.athleteProfile === undefined || isAthleteProfile(value.athleteProfile)) &&
    typeof value.paused === 'boolean' &&
    isFiniteNumber(value.windowStartedAt) &&
    value.windowStartedAt >= 0 &&
    isFiniteNumber(value.fourMonthStartedAt) &&
    value.fourMonthStartedAt >= 0 &&
    isFiniteNumber(value.createdAt) &&
    value.createdAt >= 0 &&
    isFiniteNumber(value.updatedAt) &&
    value.updatedAt >= value.createdAt
  )
}

function isAiNote(value: unknown): value is AiNote {
  return (
    isObject(value) &&
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.body) &&
    isFiniteNumber(value.createdAt) &&
    value.createdAt >= 0 &&
    isFiniteNumber(value.updatedAt) &&
    value.updatedAt >= value.createdAt
  )
}

function isAiMemorySummary(value: unknown): value is AiMemorySummary {
  return (
    isObject(value) &&
    isNonEmptyString(value.id) &&
    SUMMARY_TYPES.has(String(value.periodType)) &&
    isFiniteNumber(value.periodStartAt) &&
    value.periodStartAt >= 0 &&
    isFiniteNumber(value.periodEndAt) &&
    value.periodEndAt >= value.periodStartAt &&
    isStringArray(value.bullets) &&
    isStringArray(value.sourceSessionIds) &&
    isStringArray(value.sourceNoteIds) &&
    isStringArray(value.sourceSummaryIds) &&
    isNonEmptyString(value.model) &&
    isFiniteNumber(value.createdAt) &&
    value.createdAt >= 0 &&
    isFiniteNumber(value.updatedAt) &&
    value.updatedAt >= value.createdAt
  )
}

function isChatActionReceipt(value: unknown): value is ChatActionReceipt {
  if (!(
    isObject(value) &&
    isNonEmptyString(value.proposalId) &&
    isFiniteNumber(value.appliedAt) &&
    value.appliedAt >= 0 &&
    isNonEmptyString(value.sourceStateHash) &&
    typeof value.resultJson === 'string'
  )) {
    return false
  }
  try {
    const result = parseCoachActionResultJson(value.resultJson)
    return (
      result.proposalId === value.proposalId &&
      result.appliedAt === value.appliedAt &&
      result.sourceStateHash === value.sourceStateHash
    )
  } catch {
    return false
  }
}

function hasDenseOrder(values: number[]): boolean {
  const sorted = values.slice().sort((a, b) => a - b)
  return sorted.every((value, index) => value === index)
}

function assertUnique<T>(table: string, rows: T[], key: (row: T) => string): void {
  const seen = new Set<string>()
  for (const row of rows) {
    const id = key(row)
    if (seen.has(id)) throw new Error(`Import table "${table}" has duplicate key "${id}"`)
    seen.add(id)
  }
}

function assertDenseGroupOrders<T>(
  table: string,
  rows: T[],
  group: (row: T) => string,
  order: (row: T) => number,
): void {
  const groups = new Map<string, number[]>()
  for (const row of rows) {
    const groupId = group(row)
    const values = groups.get(groupId) ?? []
    values.push(order(row))
    groups.set(groupId, values)
  }
  for (const [groupId, orders] of groups) {
    if (!hasDenseOrder(orders)) {
      throw new Error(`Import table "${table}" has invalid order for "${groupId}"`)
    }
  }
}

function assertRelationships(data: ExportPayload['data']): void {
  const exerciseIds = new Set(data.exercises.map((row) => row.id))
  const programIds = new Set(data.programs.map((row) => row.id))
  const templateIds = new Set(data.sessionTemplates.map((row) => row.id))
  const workoutIds = new Set(data.workoutSessions.map((row) => row.id))

  if (data.programs.filter((row) => row.isActive === 1).length > 1) {
    throw new Error('Import contains more than one active program')
  }
  for (const row of data.sessionTemplates) {
    if (!programIds.has(row.programId)) {
      throw new Error(`Session template "${row.id}" references a missing program`)
    }
  }
  for (const row of data.templateExercises) {
    if (!templateIds.has(row.sessionTemplateId) || !exerciseIds.has(row.exerciseId)) {
      throw new Error(`Template exercise "${row.id}" has a broken reference`)
    }
  }
  for (const row of data.workoutSessions) {
    if (row.programId !== null && !programIds.has(row.programId)) {
      throw new Error(`Workout session "${row.id}" references a missing program`)
    }
    if (row.sessionTemplateId !== null && !templateIds.has(row.sessionTemplateId)) {
      throw new Error(`Workout session "${row.id}" references a missing template`)
    }
    if (row.exerciseSnapshot.some((item) => !exerciseIds.has(item.exerciseId))) {
      throw new Error(`Workout session "${row.id}" has a missing exercise snapshot`)
    }
  }
  for (const row of data.loggedSets) {
    if (!workoutIds.has(row.workoutSessionId) || !exerciseIds.has(row.exerciseId)) {
      throw new Error(`Logged set "${row.id}" has a broken reference`)
    }
  }
  const checkInsByWorkout = new Map(
    data.workoutSessions
      .filter(
        (row): row is WorkoutSession & {
          preWorkoutCheckIn: PreWorkoutCheckInV1
        } => row.preWorkoutCheckIn !== undefined && row.preWorkoutCheckIn !== null,
      )
      .map((row) => [row.id, row.preWorkoutCheckIn] as const),
  )
  for (const row of data.loggedSets) {
    const checkIn = checkInsByWorkout.get(row.workoutSessionId)
    if (checkIn && row.loggedAt < checkIn.recordedAt) {
      throw new Error(
        `Logged set "${row.id}" precedes its pre-workout check-in`,
      )
    }
  }

  assertDenseGroupOrders(
    'sessionTemplates',
    data.sessionTemplates,
    (row) => row.programId,
    (row) => row.order,
  )
  assertDenseGroupOrders(
    'templateExercises',
    data.templateExercises,
    (row) => row.sessionTemplateId,
    (row) => row.order,
  )
  assertDenseGroupOrders(
    'loggedSets',
    data.loggedSets,
    (row) => `${row.workoutSessionId}\u0000${row.exerciseId}`,
    (row) => row.setNumber - 1,
  )
}

export function validatePayload(
  raw: unknown,
  maxRowsPerTable?: number,
): ExportPayload {
  if (!isObject(raw)) throw new Error('Import file is not an object')
  if (
    raw.schemaVersion !== 1 &&
    raw.schemaVersion !== 2 &&
    raw.schemaVersion !== 3 &&
    raw.schemaVersion !== 4
  )
    throw new Error(`Unsupported schemaVersion: ${String(raw.schemaVersion)}`)
  const data = raw.data
  if (!isObject(data)) throw new Error('Import is missing `data`')
  const tableValidators = {
    exercises: isExercise,
    programs: isProgram,
    sessionTemplates: isSessionTemplate,
    templateExercises: isTemplateExercise,
    workoutSessions: isWorkoutSession,
    loggedSets: isLoggedSet,
    recommendations: isRecommendation,
    dailyBriefings: isDailyBriefing,
    aiMemorySettings: isAiMemorySettings,
    aiNotes: isAiNote,
    aiMemorySummaries: isAiMemorySummary,
    chatActionReceipts: isChatActionReceipt,
  } as const
  const schemaVersion = Number(raw.schemaVersion)
  for (const table of EXPORT_TABLE_NAMES) {
    const value = data[table]
    if (value === undefined) {
      if (schemaVersion >= EXPORT_TABLE_INTRODUCED_IN[table]) {
        throw new Error(
          `Import table "${table}" is missing for schemaVersion ${schemaVersion}`,
        )
      }
      continue
    }
    if (
      maxRowsPerTable !== undefined &&
      Array.isArray(value) &&
      value.length > maxRowsPerTable
    ) {
      throw new Error(
        `Import table "${table}" exceeds the ${maxRowsPerTable.toLocaleString('en-US')}-row limit`,
      )
    }
    const validator: (item: unknown) => boolean = tableValidators[table]
    if (!isArrayOf(value, validator)) {
      const detail =
        EXPORT_TABLE_INTRODUCED_IN[table] === 1
          ? 'is missing or malformed'
          : 'is malformed'
      if (table === 'workoutSessions' && Array.isArray(value)) {
        const invalidIndex = value.findIndex((row) => !isWorkoutSession(row))
        if (invalidIndex >= 0) {
          const issue = workoutSessionValidationIssue(value[invalidIndex])
          throw new Error(
            `Import table "${table}" ${detail} (row ${invalidIndex + 1}: ${issue ?? 'unknown validation error'})`,
          )
        }
      }
      throw new Error(`Import table "${table}" ${detail}`)
    }
  }
  const payload: ExportPayload = {
    schemaVersion,
    exportedAt:
      typeof raw.exportedAt === 'number' ? raw.exportedAt : Date.now(),
    appVersion: typeof raw.appVersion === 'string' ? raw.appVersion : '',
    data: {
      exercises: data.exercises as Exercise[],
      programs: data.programs as ProgramRow[],
      sessionTemplates: data.sessionTemplates as SessionTemplate[],
      templateExercises: data.templateExercises as TemplateExercise[],
      workoutSessions: (data.workoutSessions as WorkoutSession[]).map(
        normalizeWorkoutSession,
      ),
      loggedSets: data.loggedSets as LoggedSet[],
      recommendations: (data.recommendations ?? []) as Recommendation[],
      dailyBriefings: ((data.dailyBriefings ?? []) as DailyBriefing[]).map(
        sanitizeBriefing,
      ),
      aiMemorySettings: (data.aiMemorySettings ?? []) as AiMemorySettings[],
      aiNotes: (data.aiNotes ?? []) as AiNote[],
      aiMemorySummaries: (data.aiMemorySummaries ?? []) as AiMemorySummary[],
      chatActionReceipts: (data.chatActionReceipts ?? []) as ChatActionReceipt[],
    },
  }
  assertUnique('exercises', payload.data.exercises, (row) => row.id)
  assertUnique('programs', payload.data.programs, (row) => row.id)
  assertUnique('sessionTemplates', payload.data.sessionTemplates, (row) => row.id)
  assertUnique('templateExercises', payload.data.templateExercises, (row) => row.id)
  assertUnique('workoutSessions', payload.data.workoutSessions, (row) => row.id)
  assertUnique('loggedSets', payload.data.loggedSets, (row) => row.id)
  assertUnique('recommendations', payload.data.recommendations, (row) => row.id)
  assertUnique('dailyBriefings', payload.data.dailyBriefings, (row) => row.briefingDate)
  assertUnique('aiMemorySettings', payload.data.aiMemorySettings, (row) => row.id)
  assertUnique('aiNotes', payload.data.aiNotes, (row) => row.id)
  assertUnique('aiMemorySummaries', payload.data.aiMemorySummaries, (row) => row.id)
  assertUnique('chatActionReceipts', payload.data.chatActionReceipts, (row) => row.proposalId)
  assertRelationships(payload.data)
  return payload
}

export function assertImportByteLength(byteLength: number): void {
  if (
    !Number.isSafeInteger(byteLength) ||
    byteLength < 0 ||
    byteLength > MAX_IMPORT_BYTES
  ) {
    throw new Error(`Import file must be ${MAX_IMPORT_SIZE_LABEL} or smaller`)
  }
}

// Rebuild the derived uniqueness key for an imported payload. Historical
// backups predate the index and may contain case-variant duplicates; those are
// disambiguated by renaming the later row, never by dropping it, so every id,
// logged set, template reference, and snapshot survives the restore.
function withUniqueNormalizedNames(rows: Exercise[]): Exercise[] {
  const withKeys = rows.map((row) => ({
    // A backup taken before the muscle-mapping correction still carries the old
    // stock rows, and restore replaces the whole database — so without this the
    // one-time version-8 upgrade would be undone by a legacy restore. Only an
    // untouched stock row is rewritten; a customized one is restored verbatim.
    ...(correctedStockExercise(row) ?? row),
    normalizedName: normalizedExerciseName(row.name),
  }))
  const changes = new Map(
    assignUniqueNormalizedNames(withKeys).map((row) => [row.id, row]),
  )
  return withKeys.map((row) => changes.get(row.id) ?? row)
}

export async function importPayload(rawJson: string): Promise<{
  imported: Record<string, number>
  renamedExerciseCount: number
}> {
  // Reject obviously oversized strings before asking TextEncoder for another
  // allocation. UTF-8 is never smaller than the JavaScript string length.
  if (rawJson.length > MAX_IMPORT_BYTES) {
    assertImportByteLength(rawJson.length)
  }
  assertImportByteLength(new TextEncoder().encode(rawJson).byteLength)
  const parsed: unknown = JSON.parse(rawJson)
  const payload = validatePayload(parsed, MAX_IMPORT_ROWS_PER_TABLE)
  return replaceDataset(payload)
}

export interface CloudRestoreTarget extends SyncFence {
  localRevision: number
  cloudUpdatedAt: number
  // Exact local receipts backed up by the user and released by the server.
  recoveredReceipts?: ChatActionReceipt[]
}

export async function readLocalRestoreInfo() {
  return db.transaction('r', db.tables, async () => {
    const [state, workouts, programs, notes, recommendations, customExercise, settings, receipts] =
      await Promise.all([
        readLocalSyncStateInTransaction(),
        db.workoutSessions.count(),
        db.programs.count(),
        db.aiNotes.count(),
        db.recommendations.count(),
        // A stock exercise carrying the unit and dumbbell count it ships with
        // is not something the user set up; any other recorded unit or count
        // is.
        db.exercises
          .filter(
            (row) =>
              row.isCustom ||
              row.hiddenFromLibrary ||
              row.stockLoadCleared ||
              (!!row.measurement &&
                (row.measurement.loadConvention !== stockLoadConvention(row.name) ||
                  row.measurement.dumbbellCount !== stockDumbbellCount(row.name))),
          )
          .first(),
        db.aiMemorySettings.get(AI_MEMORY_SETTINGS_ID),
        db.chatActionReceipts.toArray(),
      ])
    return {
      state,
      workouts,
      receipts,
      personalData:
        state.localRevision > 0 || workouts > 0 || programs > 0 || notes > 0 ||
        recommendations > 0 || !!customExercise || !!settings?.currentContext ||
        Object.keys(settings?.athleteProfile ?? {}).length > 0 ||
        settings?.paused === true || receipts.length > 0,
    }
  })
}

export function unpublishedCoachReceipts(
  local: ChatActionReceipt[],
  remote: ChatActionReceipt[],
): ChatActionReceipt[] {
  const unpublished: ChatActionReceipt[] = []
  const saved = new Map(remote.map((receipt) => [receipt.proposalId, receipt]))
  for (const receipt of local) {
    const result = parseCoachActionResultJson(receipt.resultJson)
    if (!result.syncPending) continue
    const proof = saved.get(receipt.proposalId)
    if (!proof) {
      unpublished.push(receipt)
      continue
    }
    if (
      proof?.sourceStateHash === receipt.sourceStateHash &&
      proof.appliedAt === receipt.appliedAt
    ) {
      const cloudResult = parseCoachActionResultJson(proof.resultJson)
      const pendingResult = { ...cloudResult, syncPending: true }
      if (JSON.stringify(pendingResult) === JSON.stringify(result)) continue
    }
    throw new Error('The cloud has a different record for the same Coach change. Keep a device backup and review the change before restoring.')
  }
  return unpublished
}

// Only a validated, version-checked cloud snapshot can establish a clean
// watermark. File imports must always leave the replacement pending.
export async function restoreSnapshotPayload(
  payload: ExportPayload,
  target: CloudRestoreTarget,
) {
  return replaceDataset(validatePayload(payload, MAX_IMPORT_ROWS_PER_TABLE), target)
}

async function replaceDataset(payload: ExportPayload, cloud?: CloudRestoreTarget) {
  // The same stock-unit labelling the version-10 upgrade applied, so a backup
  // or mirror written before it cannot bring unlabelled stock history back.
  // Applied after the names are made unique, as the upgrade runs after the
  // version-7 rename, so only the row that keeps the stock name qualifies.
  const labelled = withStockLoadLabels({
    exercises: withUniqueNormalizedNames(payload.data.exercises),
    sessions: payload.data.workoutSessions,
    sets: payload.data.loggedSets,
  })
  const importedExercises = labelled.exercises
  // A cloud restore normally leaves the device in step with the mirror. When
  // labelling rewrote part of the restored copy, the device now holds data the
  // mirror does not, so that difference is recorded as one more local
  // revision and uploaded like any other edit. A file import is always left
  // pending already.
  const relabelledCloudCopy =
    cloud !== undefined && hasStockLoadLabelChanges(labelled.changes)
  await db.transaction('rw', db.tables, async () => {
    const previousSync = await readLocalSyncStateInTransaction()
    if (
      cloud &&
      (!fenceMatches(previousSync, cloud) || previousSync.localRevision !== cloud.localRevision)
    ) {
      throw new Error('Device data or pairing changed. Review the cloud copy again.')
    }
    let receipts = payload.data.chatActionReceipts
    if (cloud) {
      const missing = unpublishedCoachReceipts(await db.chatActionReceipts.toArray(), receipts)
      if (JSON.stringify(missing) !== JSON.stringify(cloud.recoveredReceipts ?? [])) {
        throw new Error('A pending Coach change on this device changed. Review the cloud copy again.')
      }
      // A receipt in this authenticated mirror has already been published.
      // Preserve its proof and allow normal Coach reconciliation to finalize it.
      receipts = receipts.map((receipt) => {
        const result = parseCoachActionResultJson(receipt.resultJson)
        if (result.syncPending !== true) return receipt
        return { ...receipt, resultJson: JSON.stringify({ ...result, syncPending: false }) }
      })
    }
    await Promise.all(db.tables.map((t) => t.clear()))
    await markDatasetReplacedInTransaction(previousSync, cloud?.cloudUpdatedAt)
    if (relabelledCloudCopy) await bumpLocalRevisionInTransaction()
    await db.exercises.bulkAdd(importedExercises)
    await db.programs.bulkAdd(payload.data.programs)
    await db.sessionTemplates.bulkAdd(payload.data.sessionTemplates)
    await db.templateExercises.bulkAdd(payload.data.templateExercises)
    await db.workoutSessions.bulkAdd(labelled.sessions)
    await db.loggedSets.bulkAdd(labelled.sets)
    await db.recommendations.bulkAdd(payload.data.recommendations)
    await db.dailyBriefings.bulkAdd(payload.data.dailyBriefings)
    await db.aiMemorySettings.bulkAdd(payload.data.aiMemorySettings)
    await db.aiNotes.bulkAdd(payload.data.aiNotes)
    await db.aiMemorySummaries.bulkAdd(payload.data.aiMemorySummaries)
    await db.chatActionReceipts.bulkAdd(receipts)
  })
  announceDatasetReplaced(cloud && !relabelledCloudCopy ? 'sync' : 'mutation')
  const renamedExerciseCount = importedExercises.filter(
    (row, index) => row.name !== payload.data.exercises[index].name,
  ).length
  return {
    renamedExerciseCount,
    imported: {
      exercises: payload.data.exercises.length,
      programs: payload.data.programs.length,
      sessionTemplates: payload.data.sessionTemplates.length,
      templateExercises: payload.data.templateExercises.length,
      workoutSessions: payload.data.workoutSessions.length,
      loggedSets: payload.data.loggedSets.length,
      recommendations: payload.data.recommendations.length,
      dailyBriefings: payload.data.dailyBriefings.length,
      aiMemorySettings: payload.data.aiMemorySettings.length,
      aiNotes: payload.data.aiNotes.length,
      aiMemorySummaries: payload.data.aiMemorySummaries.length,
      chatActionReceipts: payload.data.chatActionReceipts.length,
    },
  }
}
