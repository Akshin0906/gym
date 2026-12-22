import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { Play } from 'lucide-react'
import { Header } from '../components/Header'
import { ExerciseArt } from '../components/TrainingArt'
import { db } from '../db/schema'
import { getExercisesByIds } from '../db/repositories/exercises'
import {
  getProgram,
  getTemplateExercises,
} from '../db/repositories/programs'
import {
  SessionTemplateUnavailableError,
  startSession,
  UnfinishedWorkoutError,
} from '../db/repositories/sessions'
import type {
  Exercise,
  Program,
  SessionTemplate,
  TemplateExercise,
} from '../db/types'
import { useActiveWorkout } from '../store/activeWorkout'
import { useTimer } from '../store/timer'
import '../planning.css'

interface Data {
  template: SessionTemplate
  program: Program | null
  rows: { te: TemplateExercise; exercise: Exercise | undefined }[]
}

export function SessionPreviewScreen() {
  const { templateId } = useParams<{ templateId: string }>()
  const navigate = useNavigate()
  const { setActiveSession } = useActiveWorkout()
  const stopRest = useTimer((s) => s.stop)
  const [data, setData] = useState<Data | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!templateId) return
    let cancelled = false
    void (async () => {
      const template = await db.sessionTemplates.get(templateId)
      if (!template) {
        if (!cancelled) setNotFound(true)
        return
      }
      const [program, tes] = await Promise.all([
        getProgram(template.programId),
        getTemplateExercises(template.id),
      ])
      if (!program || !program.isActive || program.archivedAt !== null) {
        if (!cancelled) setUnavailable(true)
        return
      }
      const exMap = await getExercisesByIds(tes.map((t) => t.exerciseId))
      const rows = tes
        .slice()
        .sort((a, b) => a.order - b.order)
        .map((te) => ({ te, exercise: exMap.get(te.exerciseId) }))
      if (!cancelled) {
        setData({ template, program, rows })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [templateId])

  async function handleStart() {
    if (!data || starting) return
    setStarting(true)
    setError(null)
    try {
      let id: string
      try {
        id = await startSession(data.template, data.program)
      } catch (err) {
        if (!(err instanceof UnfinishedWorkoutError)) throw err
        const confirmed = confirm(
          'End the unfinished workout (or discard it if it is empty) and start this workout?',
        )
        if (!confirmed) {
          setStarting(false)
          return
        }
        stopRest()
        id = await startSession(data.template, data.program, {
          resolveExisting: true,
        })
      }
      setActiveSession(id)
      navigate('/workout')
    } catch (err) {
      if (err instanceof SessionTemplateUnavailableError) {
        setUnavailable(true)
      } else {
        setError(err instanceof Error ? err.message : String(err))
      }
      setStarting(false)
    }
  }

  if (notFound) {
    return (
      <>
        <Header title="Workout" back="/" />
        <p className="p-6 text-[var(--color-fg-faint)] text-center">
          This workout doesn't exist anymore.
        </p>
      </>
    )
  }

  if (unavailable) {
    return (
      <>
        <Header title="Workout unavailable" back="/" />
        <p className="p-6 text-[var(--color-fg-faint)] text-center">
          This session is not part of the active program anymore.
        </p>
      </>
    )
  }

  if (!data) {
    return (
      <>
        <Header title="Workout" back="/" />
        <p className="p-6 text-[var(--color-fg-faint)] text-center">Loading…</p>
      </>
    )
  }

  return (
    <>
      <Header
        title={data.template.name}
        subtitle={data.program?.name ?? undefined}
        back="/"
      />
      <div className="px-4 pt-1 max-w-md mx-auto">
        <h2 className="planning-title">
          {data.rows.length} {data.rows.length === 1 ? 'exercise' : 'exercises'}
        </h2>
        {data.rows.length === 0 ? (
          <div className="card p-6 text-center text-sm text-[var(--color-fg-dim)]">
            No exercises planned for this session yet.
          </div>
        ) : (
          <ol className="card planning-group preview-exercises">
            {data.rows.map(({ te, exercise }) => (
              <li key={te.id} className="planning-row">
                <span className="text-sm text-[var(--color-fg-faint)] nums min-w-3 text-center">
                  {te.order + 1}
                </span>
                <ExerciseArt
                  name={exercise?.name ?? 'Unknown exercise'}
                  muscle={exercise?.primaryMuscle}
                  size={45}
                />
                <div className="flex-1 min-w-0">
                  <p>{exercise?.name ?? 'Unknown exercise'}</p>
                  <p className="planning-note nums">
                    {te.targetSets} {te.targetSets === 1 ? 'set' : 'sets'}
                    {te.targetRepRange && ` · ${te.targetRepRange.replace(/^(\d+)\s*[-–]\s*(\d+)$/, '$1–$2 reps')}`}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="preview-start max-w-md mx-auto px-4">
        {error && (
          <p className="mb-2 text-sm text-red-400 text-center" role="alert">
            {error}
          </p>
        )}
        <button
          type="button"
          onClick={() => void handleStart()}
          disabled={starting}
          className="btn-primary w-full"
        >
          <Play size={18} fill="currentColor" />
          {starting ? 'Starting…' : 'Start workout'}
        </button>
      </div>
    </>
  )
}
