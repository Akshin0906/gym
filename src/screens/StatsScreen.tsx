import { useEffect, useMemo, useState } from 'react'
import { CalendarDays, Layers3, type LucideIcon } from 'lucide-react'
import { LiftProgressCard } from '../components/LiftProgressCard'
import { Header, SettingsLink } from '../components/Header'
import { CountUp } from '../components/CountUp'
import { LoadFailure } from '../components/Feedback'
import { StatsCardSkeleton } from '../components/Skeleton'
import { listAllExercises } from '../db/repositories/exercises'
import { listAllSets } from '../db/repositories/sessions'
import type {
  Exercise,
  LoggedSet,
  MuscleGroup,
} from '../db/types'
import { buildWeeklySetCountsSplit, type WeeklySetCountRow } from '../lib/analytics'
import { muscleActivity, WEEK_OPTIONS } from '../lib/trainingProgress'
import { MuscleHeatmap } from '../components/MuscleHeatmap'
import { MUSCLE_COLORS, MUSCLE_LABEL, MUSCLE_ORDER } from '../lib/muscles'
import { useLocalDay } from '../lib/useLocalDay'
import { format, startOfWeek, subWeeks } from 'date-fns'
import '../stats-coach.css'

const RECENT_WEEKS = 4

export function StatsScreen() {
  const [allSets, setHistory] = useState<LoggedSet[]>([])
  const [exMap, setExMap] = useState<Map<string, Exercise>>(new Map())
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  useEffect(() => {
    void (async () => {
      try {
        const [history, exs] = await Promise.all([listAllSets(), listAllExercises()])
        setHistory(history)
        setExMap(new Map(exs.map(exercise => [exercise.id, exercise])))
        setLoadError(null)
      } catch (err) {
        // A rejected IndexedDB read previously left the skeleton up forever.
        setLoadError(err instanceof Error ? err.message : String(err))
      } finally {
        setLoading(false)
      }
    })()
  }, [reloadToken])

  const setCountWeeks = useMemo(
    () => buildWeeklySetCountsSplit(allSets, exMap, WEEK_OPTIONS),
    [allSets, exMap],
  )

  const setCountMuscles = useMemo(() => {
    const present = new Set<MuscleGroup>()
    for (const row of setCountWeeks) {
      for (const m of Object.keys(row.direct) as MuscleGroup[]) present.add(m)
      for (const m of Object.keys(row.secondary) as MuscleGroup[]) present.add(m)
    }
    return MUSCLE_ORDER.filter((m) => present.has(m))
  }, [setCountWeeks])

  const today = useLocalDay()
  const week = startOfWeek(today, WEEK_OPTIONS).getTime()
  const recentSetCountWeeks = useMemo(() => {
    const byStart = new Map(setCountWeeks.map(row => [row.weekStart, row]))
    return Array.from({ length: RECENT_WEEKS }, (_, i): WeeklySetCountRow => {
      const weekStart = subWeeks(week, RECENT_WEEKS - 1 - i).getTime()
      return byStart.get(weekStart) ?? {
        weekStart, weekKey: format(weekStart, 'yyyy-MM-dd'), direct: {}, secondary: {},
      }
    })
  }, [setCountWeeks, week])

  const summary = useMemo(() => muscleActivity(allSets, exMap, new Date(today)), [allSets, exMap, today])
  const range = week === today ? format(today, 'MMMM d') : format(week, 'MMM d') + ' – ' + format(today, 'MMM d')
  const header = (
    <Header title="Stats" subtitle={range} right={<SettingsLink />} />
  )

  if (loadError) {
    return (
      <>
        {header}
        <LoadFailure
          message={`Could not load your training data: ${loadError}`}
          onRetry={() => {
            setLoading(true)
            setReloadToken((n) => n + 1)
          }}
        />
      </>
    )
  }

  if (loading) {
    return (
      <>
        {header}
        <div className="max-w-md mx-auto px-4 py-4 stats-summary">
          <StatsCardSkeleton />
          <StatsCardSkeleton />
        </div>
      </>
    )
  }

  return (
    <>
      {header}
      <div className="stats-page px-4 pb-5 mx-auto max-w-md">
        <section>
          <h2 className="sr-only">This week</h2>
          <div className="stats-summary">
            <SummaryCard
              icon={CalendarDays}
              label="Sessions"
              value={summary.sessions}
            />
            <SummaryCard
              icon={Layers3}
              label="Working sets"
              value={summary.workingSets}
            />
          </div>
        </section>

        <MuscleHeatmap muscles={summary.muscles} />
        <LiftProgressCard sets={allSets} exercises={exMap} />

        <section className="space-y-2">
          <h2 className="stats-heading">
            Weekly working sets per muscle
          </h2>
          <div className="card overflow-x-auto">
            {setCountMuscles.length === 0 ? (
              <p className="text-sm text-[var(--color-fg-faint)] p-4 text-center">
                No data.
              </p>
            ) : (
              <table className="w-full text-sm border-collapse">
                <caption className="sr-only">
                  Weekly working-set counts by muscle group, shown as direct sets where
                  the muscle was the primary mover plus secondary sets
                </caption>
                <thead>
                  <tr>
                    <th className="sticky left-0 z-10 bg-[var(--color-surface)] text-left text-[11px] font-bold uppercase tracking-wider text-[var(--color-fg-faint)] py-2 pl-3 pr-2">
                      Muscle
                    </th>
                    {recentSetCountWeeks.map((w) => (
                      <th
                        key={w.weekKey}
                        className="nums text-right text-[11px] font-bold uppercase tracking-wider text-[var(--color-fg-faint)] py-2 px-3 whitespace-nowrap"
                      >
                        {format(w.weekStart, 'M/d')}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {setCountMuscles.map((m) => (
                    <tr key={m} className="border-t border-[var(--color-border)]">
                      <th
                        scope="row"
                        className="sticky left-0 z-10 bg-[var(--color-surface)] text-left font-normal py-2 pl-3 pr-2 whitespace-nowrap"
                      >
                        <span className="inline-flex items-center gap-2">
                          <span
                            aria-hidden
                            className="w-2 h-2 rounded-full flex-shrink-0"
                            style={{ background: MUSCLE_COLORS[m] }}
                          />
                          {MUSCLE_LABEL[m]}
                        </span>
                      </th>
                      {recentSetCountWeeks.map((w) => {
                        const direct = w.direct[m] ?? 0
                        const secondary = w.secondary[m] ?? 0
                        return (
                          <td
                            key={w.weekKey}
                            className="nums text-right py-2 px-3 whitespace-nowrap"
                          >
                            {direct === 0 && secondary === 0 ? (
                              <span className="text-[var(--color-fg-faint)]">
                                –
                              </span>
                            ) : (
                              <>
                                {direct}
                                {secondary > 0 && (
                                  <span className="text-[var(--color-fg-faint)]">
                                    {' '}
                                    +{secondary}
                                  </span>
                                )}
                              </>
                            )}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <details className="stats-note">
            <summary className="min-h-11 py-3 cursor-pointer">Direct and secondary sets</summary>
            <p className="leading-relaxed">
              Working sets only — warm-ups are preparation, not training credit.
              Whole sets, counted once each: the first number is direct work where
              the muscle was the primary mover, the &ldquo;+n&rdquo; is sets where
              it was a listed secondary. The two are reported separately rather
              than blended into one weighted figure. A muscle being involved in a
              lift is not the same as that lift growing it.
            </p>
          </details>
        </section>
      </div>
    </>
  )
}

function SummaryCard({
  icon: Icon,
  label,
  value,
}: {
  icon: LucideIcon
  label: string
  value: number
}) {
  return (
    <div className="card stats-total">
      <div className="stats-label">
        <span className="stats-icon"><Icon size={17} /></span>
        {label}
      </div>
      <strong className="nums">
        <CountUp value={value} />
      </strong>
    </div>
  )
}
