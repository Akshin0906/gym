import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Plus, Search, X } from 'lucide-react'
import { getExercisesForPicker } from '../db/repositories/exercises'
import type { Exercise, MuscleGroup } from '../db/types'
import { MUSCLE_LABEL } from '../lib/muscles'
import { AccessibleDialog } from './AccessibleDialog'
import { ErrorAlert } from './Feedback'
import { ExerciseArt } from './ExerciseArt'
import '../planning.css'

interface Props {
  open: boolean
  onClose: () => void
  onPick: (exerciseId: string) => void
  excludeIds?: string[]
  title?: string
  defaultMuscle?: MuscleGroup
}

type Snap = 'half' | 'full'
const HALF_VH = 0.5
const FULL_VH = 0.88
const DISMISS_THRESHOLD_VH = 0.18

export function ExercisePickerSheet({
  open,
  onClose,
  onPick,
  excludeIds,
  title,
  defaultMuscle,
}: Props) {
  const [exercises, setExercises] = useState<Exercise[] | null>(null)
  const [query, setQuery] = useState('')
  const [snap, setSnap] = useState<Snap>('half')
  const [dragOffset, setDragOffset] = useState(0)
  const [showAll, setShowAll] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const startY = useRef<number | null>(null)
  const dragging = useRef(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const titleId = useId()

  useEffect(() => {
    if (!open) return
    setQuery('')
    setSnap('half')
    setDragOffset(0)
    setShowAll(false)
    setError(null)
    void getExercisesForPicker()
      .then(setExercises)
      .catch((caught) => {
        setError(caught instanceof Error ? caught.message : String(caught))
        setExercises([])
      })
  }, [open])

  const filtered = useMemo(() => {
    if (!exercises) return []
    const q = query.trim().toLowerCase()
    const exclude = new Set(excludeIds ?? [])
    const applyMuscle = defaultMuscle && !showAll
    return exercises.filter((e) => {
      if (exclude.has(e.id)) return false
      if (applyMuscle && e.primaryMuscle !== defaultMuscle) return false
      if (q && !e.name.toLowerCase().includes(q)) return false
      return true
    })
  }, [exercises, query, excludeIds, defaultMuscle, showAll])

  const sheetVh = snap === 'full' ? FULL_VH : HALF_VH

  const onHandlePointerDown = (e: React.PointerEvent) => {
    startY.current = e.clientY
    dragging.current = true
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
  }
  const onHandlePointerMove = (e: React.PointerEvent) => {
    if (startY.current === null || !dragging.current) return
    const dy = e.clientY - startY.current
    // Up = toward full (negative dy); down = toward dismiss
    setDragOffset(dy)
  }
  const onHandlePointerUp = () => {
    if (!dragging.current) return
    dragging.current = false
    const vh = window.innerHeight
    const dragVh = dragOffset / vh
    startY.current = null
    setDragOffset(0)
    if (dragVh > DISMISS_THRESHOLD_VH && snap === 'half') {
      onClose()
      return
    }
    if (dragVh < -0.06) {
      setSnap('full')
    } else if (dragVh > 0.06) {
      setSnap('half')
    }
  }

  if (!open) return null

  const baseHeight = `${sheetVh * 100}dvh`
  const translateY = Math.max(0, dragOffset) // only follow downward drag

  return (
    <AccessibleDialog
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      initialFocusRef={searchRef}
      overlayClassName="exercise-picker-overlay items-end justify-center"
      className="exercise-picker w-full max-w-md flex flex-col outline-none"
      style={{
        height: baseHeight,
        transform: `translateY(${translateY}px)`,
        transition: dragging.current
          ? 'none'
          : 'transform 260ms cubic-bezier(0.3, 0.9, 0.4, 1.1), height 260ms cubic-bezier(0.3, 0.9, 0.4, 1.1)',
      }}
    >
        {/* Drag handle area */}
        <div
          className="pt-2 pb-1.5 flex justify-center cursor-grab active:cursor-grabbing"
          onPointerDown={onHandlePointerDown}
          onPointerMove={onHandlePointerMove}
          onPointerUp={onHandlePointerUp}
          onPointerCancel={onHandlePointerUp}
          style={{ touchAction: 'none' }}
        >
          <span
            aria-hidden
            className="block w-10 h-1.5 rounded-full bg-[var(--color-fg-faint)] opacity-50"
          />
        </div>
        <div className="picker-heading">
          <h2 id={titleId}>
            {title ?? 'Add exercise'}
          </h2>
          {defaultMuscle && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              aria-pressed={!showAll}
              className="picker-muscle"
            >
              {showAll ? 'All' : MUSCLE_LABEL[defaultMuscle]}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="header-button"
          >
            <X size={22} />
          </button>
        </div>
        <div className="px-4 py-3">
          <label className="library-search">
            <Search size={20} aria-hidden />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onFocus={() => setSnap('full')}
              placeholder="Search"
              aria-label="Search exercises"
            />
          </label>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
          {error ? (
            <div className="p-4">
              <ErrorAlert message={error} />
            </div>
          ) : exercises === null ? (
            <p className="p-6 text-[var(--color-fg-faint)] text-sm text-center">
              Loading…
            </p>
          ) : filtered.length === 0 ? (
            <p className="p-6 text-[var(--color-fg-faint)] text-sm text-center">
              No matches.
            </p>
          ) : (
            <ul className="card planning-group">
              {filtered.map((e) => (
                <li key={e.id}>
                  <button
                    type="button"
                    onClick={() => onPick(e.id)}
                    className="planning-row w-full text-left hover:bg-[var(--color-surface-2)]"
                  >
                    <ExerciseArt name={e.name} muscle={e.primaryMuscle} size={42} />
                    <span className="flex-1 min-w-0">
                      {e.name}
                      <span className="planning-note block">
                        {MUSCLE_LABEL[e.primaryMuscle]}
                        {e.secondaryMuscles.length > 0 &&
                          ` · ${e.secondaryMuscles
                            .map((m) => MUSCLE_LABEL[m])
                            .join(', ')}`}
                      </span>
                    </span>
                    <Plus size={20} className="text-[var(--color-accent)]" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
    </AccessibleDialog>
  )
}
