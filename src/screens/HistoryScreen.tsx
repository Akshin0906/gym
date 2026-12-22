import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  isToday,
  startOfMonth,
  startOfWeek,
  subMonths,
} from 'date-fns'
import { Link, useSearchParams } from 'react-router'
import { ChevronLeft, ChevronRight, Trash2 } from 'lucide-react'
import { ErrorAlert } from '../components/Feedback'
import { Header, SettingsLink } from '../components/Header'
import { HistoryListSkeleton } from '../components/Skeleton'
import { Muscle, sessionMuscle } from '../components/TrainingArt'
import { deleteSession, listSessionsDesc } from '../db/repositories/sessions'
import type { WorkoutSession } from '../db/types'
import { relativeOrAbsolute } from '../lib/dates'
import { useActiveWorkout } from '../store/activeWorkout'
import { useLocalDay } from '../lib/useLocalDay'
import { ConsistencyCalendar } from '../components/TrainingProgress'
import { WEEK_OPTIONS, WEEKDAYS } from '../lib/trainingProgress'
import '../planning.css'

type View = 'list' | 'calendar' | 'consistency'

export function HistoryScreen() {
  const [sessions, setSessions] = useState<WorkoutSession[] | null>(null)
  const today = useLocalDay()
  const [params, setParams] = useSearchParams()
  const selected = params.get('view')
  const view = selected === 'calendar' || selected === 'consistency' ? selected : 'list'
  function setView(next: View) {
    setParams(next === 'list' ? {} : { view: next }, { replace: true })
  }
  const [error, setError] = useState<string | null>(null)
  const { sessionId: activeSessionId, setActiveSession } = useActiveWorkout()

  useEffect(() => {
    if (view === 'consistency' || sessions !== null) return
    void listSessionsDesc()
      .then(setSessions)
      .catch((caught) => {
        setError(caught instanceof Error ? caught.message : String(caught))
        setSessions([])
      })
  }, [view, sessions])

  const handleDelete = useCallback(
    async (id: string) => {
      setError(null)
      try {
        await deleteSession(id)
        if (activeSessionId === id) {
          setActiveSession(null)
        }
        setSessions((prev) =>
          prev ? prev.filter((s) => s.id !== id) : prev,
        )
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught))
      }
    },
    [activeSessionId, setActiveSession],
  )

  return (
    <>
      <Header title="History" right={<SettingsLink />} />
      <div className="max-w-md mx-auto px-4 pb-8">
        <div className="history-switch" role="group" aria-label="History view">
          <button
            type="button"
            onClick={() => setView('list')}
            aria-pressed={view === 'list'}
          >
            List
          </button>
          <button
            type="button"
            onClick={() => setView('calendar')}
            aria-pressed={view === 'calendar'}
          >
            Calendar
          </button>
          <button
            type="button"
            onClick={() => setView('consistency')}
            aria-pressed={view === 'consistency'}
          >
            Consistency
          </button>
        </div>
        {error && <ErrorAlert message={error} />}
        {view === 'consistency' ? (
          <ConsistencyCalendar key={today} />
        ) : sessions === null ? (
          <HistoryListSkeleton />
        ) : sessions.length === 0 ? (
          <p className="card p-6 text-[var(--color-fg-dim)] text-center">
            No workouts logged yet.
          </p>
        ) : view === 'list' ? (
          <ListView sessions={sessions} onDelete={handleDelete} />
        ) : (
          <CalendarView sessions={sessions} />
        )}
      </div>
    </>
  )
}

function ListView({
  sessions,
  onDelete,
}: {
  sessions: WorkoutSession[]
  onDelete: (id: string) => Promise<void>
}) {
  return (
    <ul className="card planning-group">
      {sessions.map((s) => (
        <SessionRow key={s.id} session={s} onDelete={onDelete} />
      ))}
    </ul>
  )
}

function SessionRow({
  session,
  onDelete,
}: {
  session: WorkoutSession
  onDelete: (id: string) => Promise<void>
}) {
  async function handleDeleteClick() {
    if (!confirm(`Delete workout "${session.name}"?`)) return
    await onDelete(session.id)
  }

  return (
    <li className="flex items-stretch">
      <Link
        to={`/history/${session.id}`}
        className="planning-row min-w-0 flex-1"
      >
        <Muscle type={sessionMuscle(session.name)} size={48} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span>{session.name}</span>
            {session.completedAt === null && (
              <span className="text-xs text-[var(--color-accent)]">Live</span>
            )}
          </div>
          <p className="planning-note">
            {relativeOrAbsolute(session.startedAt)}
            {session.programName && ` · ${session.programName}`}
          </p>
        </div>
        <ChevronRight size={18} aria-hidden />
      </Link>
      <button
        type="button"
        aria-label={`Delete ${session.name}`}
        onClick={() => void handleDeleteClick()}
        className="min-h-11 min-w-11 px-3 grid place-items-center text-red-300 hover:bg-red-950/35"
      >
        <Trash2 size={17} aria-hidden="true" />
      </button>
    </li>
  )
}

function CalendarView({ sessions }: { sessions: WorkoutSession[] }) {
  const [month, setMonth] = useState(() => startOfMonth(Date.now()))

  const sessionsByDay = useMemo(() => {
    const map = new Map<string, WorkoutSession[]>()
    for (const s of sessions) {
      const key = format(s.startedAt, 'yyyy-MM-dd')
      const list = map.get(key) ?? []
      list.push(s)
      map.set(key, list)
    }
    return map
  }, [sessions])

  const days = useMemo(() => {
    const start = startOfWeek(startOfMonth(month), WEEK_OPTIONS)
    const end = endOfWeek(endOfMonth(month), WEEK_OPTIONS)
    return eachDayOfInterval({ start, end })
  }, [month])

  const [selected, setSelected] = useState<Date | null>(null)
  const selectedKey = selected ? format(selected, 'yyyy-MM-dd') : null
  const selectedSessions = selectedKey
    ? sessionsByDay.get(selectedKey) ?? []
    : []

  return (
    <>
      <div className="card history-calendar">
        <div className="history-month">
          <button
            type="button"
            onClick={() => {
              setMonth(subMonths(month, 1))
              setSelected(null)
            }}
            aria-label="Previous month"
          >
            <ChevronLeft size={24} aria-hidden />
          </button>
          <h2 className="text-lg font-semibold" aria-live="polite">{format(month, 'MMMM yyyy')}</h2>
          <button
            type="button"
            onClick={() => {
              setMonth(addMonths(month, 1))
              setSelected(null)
            }}
            aria-label="Next month"
          >
            <ChevronRight size={24} aria-hidden />
          </button>
        </div>

        <div className="grid grid-cols-7 text-center text-xs font-semibold text-[var(--color-fg-faint)] mb-2">
          {WEEKDAYS.map((d, i) => (
            <div key={i}>{d}</div>
          ))}
        </div>

        <div className="history-days nums">
          {days.map((d) => {
            const key = format(d, 'yyyy-MM-dd')
            const hasSession = sessionsByDay.has(key)
            const inMonth = isSameMonth(d, month)
            const isSel = selected && isSameDay(d, selected)
            return (
              <button
                key={key}
                type="button"
                onClick={() => setSelected(d)}
                aria-label={`${format(d, 'EEEE, MMMM d')}${hasSession ? `, ${sessionsByDay.get(key)?.length ?? 0} workout${(sessionsByDay.get(key)?.length ?? 0) === 1 ? '' : 's'}` : ', no workouts'}`}
                aria-pressed={Boolean(isSel)}
                aria-current={isToday(d) ? 'date' : undefined}
                className={inMonth ? undefined : 'text-[var(--color-fg-faint)]'}
              >
                <span>{format(d, 'd')}</span>
                {hasSession && <i aria-hidden />}
              </button>
            )
          })}
        </div>
      </div>

      {selected && (
        <div className="mt-5" aria-live="polite">
          <h3 className="planning-title">
            {format(selected, 'EEEE, MMMM d')}
          </h3>
          {selectedSessions.length === 0 ? (
            <p className="card p-4 text-sm text-[var(--color-fg-faint)]">No workouts.</p>
          ) : (
            <ul className="card planning-group">
              {selectedSessions.map((s) => (
                <li key={s.id}>
                  <Link
                    to={`/history/${s.id}`}
                    className="planning-row"
                  >
                    <Muscle type={sessionMuscle(s.name)} size={56} />
                    <div className="min-w-0 flex-1">
                      {s.name}
                      {s.programName && <p className="planning-note">{s.programName}</p>}
                    </div>
                    <ChevronRight size={18} aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  )
}
