import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Pencil, Timer, Trash2, X } from 'lucide-react'
import {
  deleteSet,
  logSet,
  restoreSet,
  updateSet,
} from '../db/repositories/sessions'
import { vibrate } from '../lib/audio'
import {
  LOAD_CONVENTION_SHORT_LABELS,
  allowsZeroLoad,
  exerciseFrozenLoadFields,
  isLoadConvention,
  loadConventionsComparableForProgression,
  resolveSetDumbbellCount,
  resolveSetLoadConvention,
  resolveSnapshotDumbbellCount,
  setKindOf,
} from '../lib/measurement'
import type {
  DumbbellCount,
  Exercise,
  LoadConvention,
  LoggedSet,
  SessionExerciseSnapshot,
} from '../db/types'
import { normalizedExerciseName } from '../lib/exerciseName'
import { Toast, type ToastNotice } from './Feedback'
import '../workout.css'

interface Props {
  sessionId: string
  exerciseId: string
  existingSets: LoggedSet[]
  previousSets: LoggedSet[]
  defaultRestSeconds: number
  exercise?: Pick<Exercise, 'name' | 'isCustom' | 'measurement'>
  snapshot?: Pick<SessionExerciseSnapshot, 'loadConvention' | 'dumbbellCount'>
  onChange: () => void
  onStartRest?: (seconds: number, loggedSetCount: number) => void
  onDraftChange?: (draftId: string, dirty: boolean) => void
}

export function shouldStartSetRowSwipe(target: EventTarget | null): boolean {
  const closest = (
    target as { closest?: (selector: string) => Element | null } | null
  )?.closest
  return (
    typeof closest !== 'function' ||
    closest.call(target, 'button, input, select, textarea, a') === null
  )
}

function isWorkingSet(set: Pick<LoggedSet, 'setKind'>): boolean {
  return setKindOf(set) === 'working'
}

export function SetLogger({
  sessionId,
  exerciseId,
  existingSets,
  previousSets,
  defaultRestSeconds,
  exercise,
  snapshot,
  onChange,
  onStartRest,
  onDraftChange,
}: Props) {
  // Match logSet: a new entry follows the session plan, or the exercise when
  // the plan predates frozen units. Existing rows keep their own measurement.
  const { loadConvention, dumbbellCount } = isLoadConvention(snapshot?.loadConvention)
    ? {
        loadConvention: snapshot.loadConvention,
        dumbbellCount: resolveSnapshotDumbbellCount(snapshot),
      }
    : exerciseFrozenLoadFields(exercise)
  const stockName =
    exercise && !exercise.isCustom ? normalizedExerciseName(exercise.name) : ''
  const singleArm =
    stockName === 'single-arm dumbbell row' || stockName === 'concentration curl'

  // Holds the just-deleted set so the Undo toast can re-insert it.
  const [undo, setUndo] = useState<{ notice: ToastNotice; set: LoggedSet } | null>(
    null,
  )

  // Only pre-fill from a prior session whose sets measured the same thing.
  // Carrying "60" across from an assistance machine into a total-load exercise
  // would seed a plausible-looking but wrong number.
  //
  // Strict equality, matching the progression rules elsewhere: an unrecorded
  // legacy load is read as total pounds for DISPLAY, but "it probably meant
  // total" is not a good enough reason to type a number into today's set for
  // the user. The strip still shows those sets, labelled.
  const previousComparable =
    previousSets.length === 0 ||
    previousSets.every((set) =>
      loadConventionsComparableForProgression(
        resolveSetLoadConvention(set),
        loadConvention,
      ),
    )

  // A new WORKING set is seeded from the last comparable WORKING set. Seeding
  // from whatever happened to be logged last put a warm-up single's 100x1 into
  // a working-set row after a 40x11 working set.
  const lastWorkingHere = existingSets.filter(isWorkingSet).at(-1) ?? null
  const lastWorkingPrevious = previousComparable
    ? (previousSets.filter(isWorkingSet).at(-1) ?? null)
    : null

  const handleDelete = useCallback(
    async (set: LoggedSet) => {
      await deleteSet(set.id)
      onChange()
      setUndo({ notice: { id: set.loggedAt, message: 'Set deleted' }, set })
    },
    [onChange],
  )

  const handleUndo = useCallback(async () => {
    if (!undo) return
    await restoreSet(undo.set)
    setUndo(null)
    onChange()
  }, [undo, onChange])

  // Compare only like-for-like rows. If a previous session included warm-ups,
  // row numbers no longer align, so keep the labeled reference strip instead.
  const compareRows =
    previousSets.length > 0 &&
    previousComparable &&
    previousSets.every(isWorkingSet) &&
    existingSets.every(
      (set) => isWorkingSet(set) && resolveSetLoadConvention(set, snapshot) === loadConvention,
    )
  const reference = compareRows
    ? previousSets.slice(existingSets.length + 1)
    : previousSets

  return (
    <div className={`set-logger nums${compareRows ? ' with-prior' : ''}`}>
      {reference.length > 0 && (
        <div className="set-reference">
          <p>
            {compareRows ? 'More from last session' : 'Last session'}
            {!previousComparable && ' · different measurement'}
          </p>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {reference.map((set) => (
              <PriorValue key={set.id} set={set} />
            ))}
          </div>
          {!previousComparable && (
            <p className="mt-1">
              Recorded under a different load measurement, so these numbers are
              shown for reference only and are not pre-filled.
            </p>
          )}
        </div>
      )}

      <div className="set-line set-labels" aria-hidden="true">
        <span>Set</span>
        {compareRows && <span>Previous</span>}
        <span>{loadLabel(loadConvention)}</span>
        <span>Reps</span>
        <span>RPE</span>
        <Check size={14} strokeWidth={2.7} />
      </div>
      {existingSets.length > 0 && (
        <ul>
          {existingSets.map((s, index) => (
            <SetRow
              key={s.id}
              set={s}
              singleArm={singleArm}
              snapshot={snapshot}
              loadConvention={loadConvention}
              prior={compareRows ? previousSets[index] ?? null : undefined}
              onChange={onChange}
              onDelete={() => void handleDelete(s)}
              onDraftChange={onDraftChange}
            />
          ))}
        </ul>
      )}

      <NewSetRow
        sessionId={sessionId}
        exerciseId={exerciseId}
        nextSetNumber={
          existingSets.length
            ? Math.max(...existingSets.map((s) => s.setNumber)) + 1
            : 1
        }
        prior={compareRows ? previousSets[existingSets.length] ?? null : undefined}
        previousSet={lastWorkingHere ?? lastWorkingPrevious}
        defaultRestSeconds={defaultRestSeconds}
        loadConvention={loadConvention}
        dumbbellCount={dumbbellCount}
        singleArm={singleArm}
        onLogged={onChange}
        onStartRest={onStartRest}
        onDraftChange={onDraftChange}
      />

      <Toast
        notice={undo?.notice ?? null}
        onDismiss={() => setUndo(null)}
        action={undo ? { label: 'Undo', onClick: () => void handleUndo() } : undefined}
        durationMs={5000}
      />
    </div>
  )
}

// Compact enough for the load column on a phone. The hint gives the full unit.
function loadLabel(convention: LoadConvention) {
  return convention === 'per_dumbbell' ? 'lb each' : LOAD_CONVENTION_SHORT_LABELS[convention]
}

function PriorValue({ set }: { set?: LoggedSet | null }) {
  if (set === undefined) return null
  if (!set) return <span className="set-prior">—</span>
  return (
    <span className="set-prior">
      <span className="sr-only">Previous session, </span>
      {set.weightLbs} {loadLabel(resolveSetLoadConvention(set))} × {set.reps}
      {set.rpe !== null && ` @${set.rpe}`}
      {!isWorkingSet(set) && ' warm-up'}
    </span>
  )
}

function SetRow({
  set,
  singleArm,
  snapshot,
  prior,
  loadConvention,
  onChange,
  onDelete,
  onDraftChange,
}: {
  set: LoggedSet
  singleArm: boolean
  snapshot?: Props['snapshot']
  prior?: LoggedSet | null
  loadConvention: LoadConvention
  onChange: () => void
  onDelete: () => void
  onDraftChange?: (draftId: string, dirty: boolean) => void
}) {
  const [editing, setEditing] = useState(false)
  const [w, setW] = useState(String(set.weightLbs))
  const [r, setR] = useState(String(set.reps))
  const [rpe, setRpe] = useState(set.rpe === null ? '' : String(set.rpe))
  const [error, setError] = useState<string | null>(null)
  // Edit using the set's saved measurement, with its original frozen workout
  // plan as the fallback for historical rows.
  const editConvention = resolveSetLoadConvention(set, snapshot)
  const dumbbellCount = resolveSetDumbbellCount(set, snapshot)
  const repsPerArm = singleArm && editConvention === 'per_dumbbell' && dumbbellCount === 2
  const unitOverride = editConvention !== loadConvention ? editConvention : undefined
  const editDirty =
    editing &&
    (w !== String(set.weightLbs) ||
      r !== String(set.reps) ||
      rpe !== (set.rpe === null ? '' : String(set.rpe)))

  useEffect(() => {
    const draftId = `edit:${set.id}`
    onDraftChange?.(draftId, editDirty)
    return () => onDraftChange?.(draftId, false)
  }, [editDirty, onDraftChange, set.id])

  // Swipe-to-delete state
  const [dragX, setDragX] = useState(0)
  const [revealed, setRevealed] = useState(false)
  const startX = useRef<number | null>(null)
  const moved = useRef(false)
  const REVEAL_THRESHOLD = 80
  const MAX_REVEAL = 96

  const onPointerDown = (e: React.PointerEvent) => {
    if (editing) return
    // Action controls live inside the swipe surface. Capturing their pointer on
    // the parent retargets the eventual click on touch devices, making Edit
    // appear to focus without opening. Leave interactive descendants alone.
    if (!shouldStartSetRowSwipe(e.target)) return
    startX.current = e.clientX
    moved.current = false
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
  }
  const onPointerMove = (e: React.PointerEvent) => {
    if (startX.current === null || editing) return
    const dx = e.clientX - startX.current
    if (Math.abs(dx) > 4) moved.current = true
    // Only allow leftward swipe (negative dx), clamp to -MAX_REVEAL.
    const base = revealed ? -MAX_REVEAL : 0
    const next = Math.min(0, Math.max(-MAX_REVEAL, base + dx))
    setDragX(next)
  }
  const onPointerUp = () => {
    if (startX.current === null) return
    startX.current = null
    setRevealed(dragX <= -REVEAL_THRESHOLD)
    setDragX((d) => (d <= -REVEAL_THRESHOLD ? -MAX_REVEAL : 0))
  }
  const onPointerCancel = onPointerUp

  const collapse = useCallback(() => {
    setRevealed(false)
    setDragX(0)
  }, [])

  async function save() {
    try {
      await updateSet(set.id, {
        weightLbs: Number(w),
        reps: Number(r),
        rpe: rpe === '' ? null : Number(rpe),
      })
      setEditing(false)
      setError(null)
      onChange()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  if (editing) {
    return (
      <li className="set-editor">
        <div className="set-line">
          <span><span className="sr-only">Set </span>{set.setNumber}</span>
          <PriorValue set={prior} />
          <NumField
            value={w}
            setValue={setW}
            placeholder={loadLabel(editConvention)}
            ariaLabel={weightFieldLabel(editConvention)}
            allowZero={allowsZeroLoad(editConvention)}
          />
          <NumField
            value={r}
            setValue={setR}
            placeholder={repsPerArm ? 'reps/arm' : 'reps'}
            ariaLabel={repsPerArm ? 'Reps per arm' : 'Reps'}
          />
          <NumField
            value={rpe}
            setValue={setRpe}
            placeholder="RPE"
            ariaLabel="RPE"
            optional
          />
          <Pencil size={16} />
        </div>
        <RowInfo set={set} unit={unitOverride} />
        {editConvention === 'per_dumbbell' && (
          <DumbbellLoggingHint count={dumbbellCount} singleArm={singleArm} />
        )}
        {error && <p className="text-xs text-red-400 px-1">{error}</p>}
        <div className="set-actions">
          <button
            type="button"
            aria-label="Delete set"
            onClick={onDelete}
            className="btn-ghost text-red-400"
          >
            <Trash2 size={17} />
          </button>
          <button
            type="button"
            onClick={() => void save()}
            className="btn-primary text-sm flex-1 py-2"
          >
            <Check size={16} /> Save
          </button>
          <button
            type="button"
            onClick={() => setEditing(false)}
            className="btn-ghost text-sm"
            aria-label="Cancel"
          >
            <X size={16} />
          </button>
        </div>
      </li>
    )
  }

  return (
    <li className="relative overflow-hidden rounded-xl">
      {/* Delete reveal layer */}
      <button
        type="button"
        aria-label="Delete set"
        aria-hidden={!revealed}
        tabIndex={revealed ? 0 : -1}
        onClick={onDelete}
        className="absolute inset-y-0 right-0 flex items-center justify-center gap-1.5 px-4 font-semibold text-sm"
        style={{
          width: 96,
          background: 'oklch(0.45 0.18 25)',
          color: 'oklch(0.98 0.04 25)',
        }}
      >
        <Trash2 size={16} />
        Delete
      </button>
      {/* Set row content (slides) */}
      <div
        className="set-record"
        style={{
          transform: `translateX(${dragX}px)`,
          transition: startX.current === null ? 'transform 220ms cubic-bezier(0.3, 0.9, 0.4, 1.1)' : 'none',
          touchAction: 'pan-y',
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onClick={(e) => {
          if (revealed) {
            e.preventDefault()
            e.stopPropagation()
            collapse()
            return
          }
          if (moved.current) {
            e.preventDefault()
            e.stopPropagation()
          }
        }}
      >
        <div className="set-line">
          <span><span className="sr-only">Set </span>{set.setNumber}</span>
          <PriorValue set={prior} />
          <strong>
            <span className="sr-only">{weightFieldLabel(editConvention)} </span>
            {set.weightLbs}
          </strong>
          <strong>
            {set.reps}
            <span className="sr-only">{repsPerArm ? ' reps per arm' : ' reps'}</span>
          </strong>
          <strong><span className="sr-only">RPE </span>{set.rpe ?? '–'}</strong>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              if (revealed) return collapse()
              setW(String(set.weightLbs))
              setR(String(set.reps))
              setRpe(set.rpe === null ? '' : String(set.rpe))
              setError(null)
              setEditing(true)
            }}
            aria-label="Edit set"
            title="Edit set"
            className="set-edit"
          >
            <Check size={18} strokeWidth={3.3} />
            <Pencil size={16} />
          </button>
        </div>
        <RowInfo set={set} unit={unitOverride} />
      </div>
    </li>
  )
}

// A legacy or imported row may use a different measurement from the heading.
function RowInfo({ set, unit }: { set: LoggedSet; unit?: LoadConvention }) {
  if (!unit && isWorkingSet(set)) return null
  return (
    <div className="set-info">
      {!isWorkingSet(set) && <span>Warm-up</span>}
      {unit && <span>{weightFieldLabel(unit)}</span>}
    </div>
  )
}

function NewSetRow({
  sessionId,
  exerciseId,
  nextSetNumber,
  prior,
  previousSet,
  defaultRestSeconds,
  loadConvention,
  dumbbellCount,
  singleArm,
  onLogged,
  onStartRest,
  onDraftChange,
}: {
  sessionId: string
  exerciseId: string
  nextSetNumber: number
  prior?: LoggedSet | null
  previousSet: LoggedSet | null
  defaultRestSeconds: number
  loadConvention: LoadConvention
  dumbbellCount?: DumbbellCount
  singleArm: boolean
  onLogged: () => void
  onStartRest?: (seconds: number, loggedSetCount: number) => void
  onDraftChange?: (draftId: string, dirty: boolean) => void
}) {
  const [w, setW] = useState(previousSet ? String(previousSet.weightLbs) : '')
  const [r, setR] = useState(previousSet ? String(previousSet.reps) : '')
  const [rpe, setRpe] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const repsPerArm = singleArm && loadConvention === 'per_dumbbell' && dumbbellCount === 2
  const committedSetCountRef = useRef(nextSetNumber - 1)
  const committedDraftRef = useRef({ w, r, rpe })
  const draftDirty = isNewSetDraftDirty({ w, r, rpe }, committedDraftRef.current)

  useEffect(() => {
    committedSetCountRef.current = nextSetNumber - 1
  }, [nextSetNumber])

  useEffect(() => {
    const draftId = `new:${exerciseId}`
    onDraftChange?.(draftId, draftDirty)
    return () => onDraftChange?.(draftId, false)
  }, [draftDirty, exerciseId, onDraftChange])

  async function submit() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await logSet({
        sessionId,
        exerciseId,
        weightLbs: Number(w),
        reps: Number(r),
        rpe: rpe === '' ? null : Number(rpe),
      })
      // Light tactile confirmation that the set committed — the most frequent
      // in-gym action, otherwise silent.
      vibrate(10)
      committedDraftRef.current = { w, r, rpe: '' }
      setRpe('')
      // Update synchronously before the IndexedDB refresh/rerender. A fast tap
      // on Start Rest must see the just-committed final set.
      committedSetCountRef.current = result.setNumber
      onLogged()
      // Rest timer does NOT auto-start on log — start it manually with the
      // Timer button below. (onStartRest is still wired to that button.)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <div className="set-line">
        <span><span className="sr-only">Set </span>{nextSetNumber}</span>
        <PriorValue set={prior} />
        <NumField
          value={w}
          setValue={setW}
          placeholder={loadLabel(loadConvention)}
          ariaLabel={weightFieldLabel(loadConvention)}
          allowZero={allowsZeroLoad(loadConvention)}
        />
        <NumField
          value={r}
          setValue={setR}
          placeholder={repsPerArm ? 'reps/arm' : 'reps'}
          ariaLabel={repsPerArm ? 'Reps per arm' : 'Reps'}
        />
        <NumField
          value={rpe}
          setValue={setRpe}
          placeholder="RPE"
          ariaLabel="RPE"
          optional
        />
        <Pencil size={16} />
      </div>
      {loadConvention === 'per_dumbbell' && (
        <DumbbellLoggingHint count={dumbbellCount} singleArm={singleArm} />
      )}
      {error && <p className="text-xs text-red-400 px-1">{error}</p>}
      <div className="set-actions">
        <button
          type="submit"
          disabled={busy}
          className="btn-primary flex-1 py-3 text-base"
        >
          <Check size={18} strokeWidth={2.5} /> Log set
        </button>
        {onStartRest && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              onStartRest(defaultRestSeconds, committedSetCountRef.current)
            }
            aria-label={`Start ${defaultRestSeconds}s rest`}
            className="btn-secondary text-sm px-3"
          >
            <Timer size={16} /> {defaultRestSeconds}s
          </button>
        )}
      </div>
    </form>
  )
}

function DumbbellLoggingHint({ count, singleArm }: { count?: DumbbellCount; singleArm: boolean }) {
  let repsHint: string
  if (count === 2) {
    repsHint = singleArm
      ? 'Log both arms as one set and enter the reps for one arm.'
      : 'Log the pair as one set. For single-arm work, enter reps per arm in one set for both arms.'
  } else if (count === 1) {
    repsHint = singleArm
      ? 'Log a separate set for each arm.'
      : 'For single-arm work, log a separate set for each arm.'
  } else {
    repsHint = 'This set has no dumbbell count and is excluded from volume.'
  }
  return (
    <p className="set-load-hint">
      Enter the weight of one dumbbell. {repsHint}
    </p>
  )
}

export function isNewSetDraftDirty(
  current: { w: string; r: string; rpe: string },
  committed: { w: string; r: string; rpe: string },
): boolean {
  return (
    current.w !== committed.w ||
    current.r !== committed.r ||
    current.rpe !== committed.rpe
  )
}

// Names the number honestly. "Weight in pounds" is wrong for an assistance
// machine or a bodyweight movement, and the label is what a screen reader says.
export function weightFieldLabel(convention: LoadConvention): string {
  switch (convention) {
    case 'per_dumbbell':
      return 'Weight per dumbbell in pounds'
    case 'machine_setting':
      return 'Machine setting'
    case 'bodyweight':
      return 'Added weight in pounds'
    case 'assistance':
      return 'Assistance weight in pounds'
    default:
      return 'Weight in pounds'
  }
}

function NumField({
  value,
  setValue,
  placeholder,
  ariaLabel,
  optional,
  allowZero,
}: {
  value: string
  setValue: (s: string) => void
  placeholder: string
  ariaLabel: string
  optional?: boolean
  // Bodyweight with no added load, and an unassisted rep on an assistance
  // machine, are both legitimately 0.
  allowZero?: boolean
}) {
  return (
    <input
      type="number"
      inputMode="decimal"
      min={allowZero ? 0 : undefined}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      placeholder={placeholder}
      aria-label={ariaLabel}
      required={!optional}
      className="set-input"
    />
  )
}
