import { useEffect, useState } from 'react'
import { liveQuery } from 'dexie'
import { differenceInMinutes, format, isToday } from 'date-fns'
import { Link } from 'react-router'
import { Check, ChevronDown, ChevronRight, Flame } from 'lucide-react'
import { db } from '../db/schema'
import { HISTORY_WEEKS, STREAK_MIN_WORKOUTS, trainingProgress, WEEK_GOAL } from '../lib/trainingProgress'
import { Muscle, sessionMuscle } from './TrainingArt'
import '../progress.css'

function useProgress() {
  const [progress, setProgress] = useState<ReturnType<typeof trainingProgress> | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const query = liveQuery(() =>
      db.transaction('r', db.workoutSessions, db.loggedSets, async () => {
        const [sessions, sets] = await Promise.all([
          db.workoutSessions.orderBy('startedAt').reverse().toArray(),
          db.loggedSets.toArray(),
        ])
        return trainingProgress(sessions, sets, new Date())
      }),
    )
    const subscription = query.subscribe({ next: setProgress, error: () => setFailed(true) })
    return () => subscription.unsubscribe()
  }, [])
  return { progress, failed }
}

export function WeeklyStreak() {
  const { progress, failed } = useProgress()
  if (failed) return <p role="alert">Could not load your workout streak.</p>
  if (!progress) return null
  const { streak, weeklyCount, current } = progress
  return (
    <Link className="card streak-card" to="/history?view=consistency">
      <div className="progress-title">
        <span className="streak-fire">
          <Flame fill="currentColor" size={25} />
        </span>
        <div>
          <h2>{streak ? `${streak}-week streak` : 'Start a streak'}</h2>
          <p>At least {STREAK_MIN_WORKOUTS} workouts per week</p>
        </div>
        <ChevronRight size={17} />
      </div>
      <div className="streak-week">
        {current.map(({ date, workouts }) => (
          <div
            key={date.getTime()}
            aria-label={`${format(date, 'EEEE, MMMM d')}, ${workouts.length} workouts`}
          >
            <small>{format(date, 'EEEEE')}</small>
            <span
              className={workouts.length ? 'trained' : ''}
              aria-current={isToday(date) ? 'date' : undefined}
            >
              {workouts.length ? <Check size={18} strokeWidth={3} /> : format(date, 'd')}
            </span>
          </div>
        ))}
      </div>
      <div className="streak-goal">
        <span>
          <b>
            {weeklyCount} of {WEEK_GOAL}
          </b>{' '}
          workouts this week
        </span>
        <span aria-hidden>
          {Array.from({ length: WEEK_GOAL }, (_, i) => (
            <i key={i} className={i < weeklyCount ? 'filled' : ''} />
          ))}
        </span>
      </div>
    </Link>
  )
}

function intensity(count: number) {
  if (!count) return 0
  if (count <= 9) return 1
  if (count <= 14) return 2
  if (count <= 18) return 3
  return 4
}

export function ConsistencyCalendar() {
  const { progress, failed } = useProgress()
  const [selected, setSelected] = useState<number>()
  const [bySets, setBySets] = useState(true)
  if (failed) return <p role="alert">Could not load your workout history.</p>
  if (!progress) return <p role="status">Loading workouts…</p>
  const { days, current, streak, workouts, sets } = progress
  const today = days.find((d) => isToday(d.date)) ?? days[days.length - 1]
  const day =
    days.find((d) => d.date.getTime() === selected) ??
    [...days].reverse().find((d) => d.workouts.length > 0) ??
    today
  return (
    <>
      <section className="card consistency" aria-labelledby="consistency-title">
        <div className="progress-title">
          <div>
            <h2 id="consistency-title">Last {HISTORY_WEEKS} weeks</h2>
            <p>
              {format(days[0].date, 'MMM d')} – {format(today.date, 'MMM d')}
            </p>
          </div>
          <label className="consistency-metric">
            <select
              aria-label="Activity metric"
              value={bySets ? 'Sets' : 'Days'}
              onChange={(e) => setBySets(e.target.value === 'Sets')}
            >
              <option>Sets</option>
              <option>Days</option>
            </select>
            <ChevronDown size={14} aria-hidden />
          </label>
        </div>
        <div className="consistency-grid">
          {days.map(
            ({ date }, i) =>
              date.getDate() === 1 &&
              i < days.length - 7 && (
                <small key={date.getTime()} style={{ gridColumn: Math.floor(i / 7) + 2, gridRow: 1 }}>
                  {format(date, 'MMM')}
                </small>
              ),
          )}
          {current.map(({ date }, i) => (
            <small key={i} style={{ gridColumn: 1, gridRow: i + 2 }}>
              {i % 2 ? '' : format(date, 'EEEEE')}
            </small>
          ))}
          {days.map((d, i) => {
            const label = `${format(d.date, 'EEEE, MMMM d, yyyy')}, ${d.workouts.length} workouts, ${d.sets} sets`
            return (
              <button
                key={d.date.getTime()}
                type="button"
                title={label}
                aria-label={label}
                className="progress-tone"
                data-level={bySets ? intensity(d.sets) : d.workouts.length ? 4 : 0}
                style={{ gridRow: (i % 7) + 2, gridColumn: Math.floor(i / 7) + 2 }}
                disabled={d.future}
                aria-pressed={day === d}
                aria-current={isToday(d.date) ? 'date' : undefined}
                onClick={() => setSelected(d.date.getTime())}
              />
            )
          })}
        </div>
        <div className="consistency-key">
          {bySets ? 'Fewer sets' : 'Off'}
          {(bySets ? [0, 1, 2, 3, 4] : [0, 4]).map((level) => (
            <i className="progress-tone" data-level={level} key={level} />
          ))}
          {bySets ? 'More' : 'Trained'}
        </div>
        <div className="consistency-totals">
          <div>
            <b>{workouts}</b>Workouts
          </div>
          <div>
            <b>{sets}</b>Sets
          </div>
          <div>
            <b>
              {streak} <small>wk</small>
            </b>
            Streak
          </div>
          <div role="group" aria-label="Average workouts per week">
            <b>
              {(workouts / HISTORY_WEEKS).toFixed(1)}<small aria-hidden="true">/wk</small>
            </b>
            Avg
          </div>
        </div>
      </section>
      <section className="consistency-detail" aria-live="polite">
        <h3 className="planning-title">{format(day.date, 'EEEE, MMMM d')}</h3>
        {day.workouts.length === 0 && (
          <p className="card p-4 text-sm text-[var(--color-fg-faint)]">No completed workouts.</p>
        )}
        {day.workouts.map((w) => (
          <Link key={w.id} to={`/history/${w.id}`} className="card planning-row">
            <Muscle type={sessionMuscle(w.name)} size={48} />
            <div>
              <strong>{w.name}</strong>
              <p className="planning-note">
                {w.exercises} exercise{w.exercises === 1 ? '' : 's'} · {w.sets} set
                {w.sets === 1 ? '' : 's'} · {differenceInMinutes(w.completedAt, w.startedAt)}&nbsp;min
              </p>
            </div>
            <ChevronRight size={16} />
          </Link>
        ))}
      </section>
    </>
  )
}
