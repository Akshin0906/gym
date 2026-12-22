import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { ChevronRight, Eye, EyeOff, Plus, Search } from 'lucide-react'
import { Header, SettingsLink } from '../components/Header'
import { ErrorAlert } from '../components/Feedback'
import { ExerciseListSkeleton } from '../components/Skeleton'
import { ExerciseArt } from '../components/ExerciseArt'
import { listAllExercises } from '../db/repositories/exercises'
import type { Exercise, MuscleGroup } from '../db/types'
import { MUSCLE_LABEL, MUSCLE_ORDER } from '../lib/muscles'
import '../planning.css'

type Filter = 'all' | MuscleGroup

export function LibraryScreen() {
  const navigate = useNavigate()
  const [exercises, setExercises] = useState<Exercise[] | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void listAllExercises()
      .then(setExercises)
      .catch((caught) => {
        setError(caught instanceof Error ? caught.message : String(caught))
        setExercises([])
      })
  }, [])

  const filtered = useMemo(() => {
    if (!exercises) return []
    const q = query.trim().toLowerCase()
    return exercises.filter((e) => {
      if (filter !== 'all' && e.primaryMuscle !== filter) return false
      if (q && !e.name.toLowerCase().includes(q)) return false
      return true
    })
  }, [exercises, query, filter])

  const visible = filtered.filter((e) => !e.hiddenFromLibrary)
  const hidden = filtered.filter((e) => e.hiddenFromLibrary)

  return (
    <>
      <Header
        title="Library"
        subtitle={exercises ? `${exercises.length} exercises` : undefined}
        right={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => navigate('/library/new')}
              className="header-button"
              aria-label="Add exercise"
            >
              <Plus size={24} />
            </button>
            <SettingsLink />
          </div>
        }
      />

      <div className="px-4 max-w-md mx-auto">
        <label className="library-search">
          <Search size={20} aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search exercises"
            aria-label="Search exercises"
          />
        </label>
        <div className="library-filters" role="group" aria-label="Filter by muscle">
          <Chip active={filter === 'all'} onClick={() => setFilter('all')}>
            All
          </Chip>
          {MUSCLE_ORDER.map((m) => (
            <Chip
              key={m}
              active={filter === m}
              onClick={() => setFilter(m)}
            >
              {MUSCLE_LABEL[m]}
            </Chip>
          ))}
        </div>
      </div>

      <div className="px-4 pb-8 max-w-md mx-auto">
        {error && <ErrorAlert message={error} />}
        {exercises === null ? (
          <ExerciseListSkeleton />
        ) : visible.length === 0 && hidden.length === 0 ? (
          <p className="text-[var(--color-fg-faint)] py-8 text-center">
            No matches.
          </p>
        ) : (
          <>
            <ExerciseGroup items={visible} />
            {hidden.length > 0 && (
              <details className="mt-6">
                <summary className="planning-title flex items-center gap-2 cursor-pointer">
                  <EyeOff size={14} /> Hidden ({hidden.length})
                </summary>
                <ExerciseGroup items={hidden} />
              </details>
            )}
          </>
        )}
      </div>
    </>
  )
}

function Chip({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
    >
      <span>{children}</span>
    </button>
  )
}

function ExerciseGroup({ items }: { items: Exercise[] }) {
  const byMuscle = new Map<MuscleGroup, Exercise[]>()
  for (const m of MUSCLE_ORDER) byMuscle.set(m, [])
  for (const e of items) byMuscle.get(e.primaryMuscle)?.push(e)

  return (
    <>
      {MUSCLE_ORDER.map((m) => {
        const group = byMuscle.get(m) ?? []
        if (group.length === 0) return null
        return (
          <section key={m} className="mt-5">
            <h2 className="planning-title">{MUSCLE_LABEL[m]}</h2>
            <ul className="card planning-group">
              {group.map((e) => (
                <li key={e.id}>
                  <Link
                    to={`/library/${e.id}`}
                    className="planning-row"
                  >
                    <ExerciseArt name={e.name} muscle={e.primaryMuscle} size={42} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        {e.hiddenFromLibrary && (
                          <EyeOff size={14} aria-label="Hidden" />
                        )}
                        {!e.hiddenFromLibrary && e.isCustom && (
                          <Eye size={14} className="text-[var(--color-accent)]" aria-hidden />
                        )}
                        <span>{e.name}</span>
                        {e.isCustom && (
                          <span className="text-xs text-[var(--color-fg-faint)]">Custom</span>
                        )}
                      </div>
                      {e.secondaryMuscles.length > 0 && (
                        <p className="planning-note">
                          {e.secondaryMuscles.map((sm) => MUSCLE_LABEL[sm]).join(' · ')}
                        </p>
                      )}
                    </div>
                    <ChevronRight size={18} aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </>
  )
}
