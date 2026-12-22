import { useEffect, useMemo, useState } from 'react'
import { LiftProgressCard } from '../components/LiftProgressCard'
import { Header, SettingsLink } from '../components/Header'
import { CountUp } from '../components/CountUp'
import { LoadFailure } from '../components/Feedback'
import { StatsCardSkeleton } from '../components/Skeleton'
import { listAllExercises } from '../db/repositories/exercises'
import { readStatsSetHistory } from '../db/repositories/sessions'
import type {
  Exercise,
  LoggedSet,
  MuscleGroup,
} from '../db/types'
import {
  buildWeeklySetCountsSplit,
  lastNIsoWeeks,
  summarizeTonnage,
} from '../lib/analytics'
import { countWorkingSets } from '../lib/measurement'
import { MUSCLE_COLORS, MUSCLE_LABEL, MUSCLE_ORDER } from '../lib/muscles'
import { format, isWithinInterval, subDays } from 'date-fns'

const RECENT_WEEKS = 4

function fmtVolume(n: number): string {
  return n.toLocaleString(undefined, { maximumFractionDigits: 1 })
}

export function StatsScreen() {
  const [{ sets: allSets, volumeSets }, setHistory] = useState<{
    sets: LoggedSet[]
    volumeSets: LoggedSet[]
  }>({ sets: [], volumeSets: [] })
  const [exMap, setExMap] = useState<Map<string, Exercise>>(new Map())
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  useEffect(() => {
    void (async () => {
      try {
        const [history, exs] = await Promise.all([readStatsSetHistory(), listAllExercises()])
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
    () => buildWeeklySetCountsSplit(allSets, exMap),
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

  const recentSetCountWeeks = useMemo(() => {
    const byKey = new Map(setCountWeeks.map((row) => [row.weekKey, row]))
    // Use calendar weeks so gaps stay visible even when no sets were logged.
    return lastNIsoWeeks([], RECENT_WEEKS).map(
      (week) =>
        byKey.get(week.weekKey) ?? {
          weekKey: week.weekKey,
          weekStart: week.weekStart,
          direct: {},
          secondary: {},
        },
    )
  }, [setCountWeeks])

  const summary = useMemo(() => {
    const now = new Date()
    const weekAgo = subDays(now, 7)
    const inWeek = volumeSets.filter((s) =>
      isWithinInterval(s.loggedAt, { start: weekAgo, end: now }),
    )
    const tonnage = summarizeTonnage(inWeek)
    const sessions7d = new Set(inWeek.map((s) => s.workoutSessionId)).size
    const workingSets7d = countWorkingSets(inWeek)
    const warmupSets7d = inWeek.length - workingSets7d
    return { tonnage, sessions7d, workingSets7d, warmupSets7d }
  }, [volumeSets])

  if (loadError) {
    return (
      <>
        <Header title="Stats" right={<SettingsLink />} />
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
        <Header title="Stats" right={<SettingsLink />} />
        <div className="px-4 py-4 grid grid-cols-3 gap-2">
          <StatsCardSkeleton />
          <StatsCardSkeleton />
          <StatsCardSkeleton />
        </div>
      </>
    )
  }

  return (
    <>
      <Header title="Stats" right={<SettingsLink />} />
      <div className="mx-auto max-w-lg px-4 py-4">
        <section className="border-b border-border pb-4 mb-1">
          <h2 className="text-[11px] font-bold uppercase tracking-widest text-fg-dim">
            Last 7 days
          </h2>
          <div className="grid grid-cols-[0.8fr_1fr_1.2fr] gap-2 mt-2">
            <SummaryCard label="Sessions" value={summary.sessions7d} />
            <SummaryCard label="Working sets" value={summary.workingSets7d} />
            <SummaryCard label="Volume" value={summary.tonnage.tonnage} suffix=" lb·reps"
              format={fmtVolume} />
          </div>
          {(summary.warmupSets7d > 0 || summary.tonnage.excludedSets > 0 || summary.tonnage.assumedUnitSets > 0) && (
            <details className="text-xs text-fg-dim">
              <summary className="cursor-pointer py-3">
                {summary.tonnage.excludedSets > 0
                  ? 'Some sets excluded from volume'
                  : summary.tonnage.assumedUnitSets > 0 ? 'Some weights use assumed units' : 'About warm-up sets'}
              </summary>
              <p className="leading-relaxed">
                Volume counts each set once.
                {summary.warmupSets7d > 0 &&
                  ` ${summary.warmupSets7d} warm-up set${summary.warmupSets7d === 1 ? '' : 's'} excluded from the set count.`}
                {summary.tonnage.excludedSets > 0 &&
                  ` ${summary.tonnage.excludedSets} set${summary.tonnage.excludedSets === 1 ? '' : 's'} excluded from volume (recorded per dumbbell with no dumbbell count, as a machine setting, as assistance, or as added bodyweight).`}
                {summary.tonnage.assumedUnitSets > 0 &&
                  ` ${summary.tonnage.assumedUnitSets} set${summary.tonnage.assumedUnitSets === 1 ? '' : 's'} assume pounds because no load unit was recorded.`}
              </p>
            </details>
          )}
        </section>

        <LiftProgressCard sets={allSets} exercises={exMap} />

        <section className="mt-7 space-y-2">
          <h2 className="text-[11px] font-bold uppercase tracking-widest text-[var(--color-fg-faint)] px-1">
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
          <details className="text-xs text-fg-dim px-1">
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
  label,
  value,
  suffix,
  format,
}: {
  label: string
  value: number
  suffix?: string
  format?: (n: number) => string
}) {
  return (
    <div className="min-w-0">
      <div className="nums text-[clamp(1.125rem,6vw,1.5rem)] font-semibold tracking-tight wrap-anywhere">
        <CountUp value={value} format={format} />
      </div>
      <span className="text-xs text-fg-dim">{label}</span>
      {suffix && <span className="text-[11px] text-fg-faint whitespace-nowrap">{suffix}</span>}
    </div>
  )
}
