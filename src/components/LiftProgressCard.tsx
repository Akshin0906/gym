import { useId, useMemo, useRef, useState } from 'react'
import { format, isSameYear } from 'date-fns'
import { Check, ChevronDown, Plus, X } from 'lucide-react'
import {
  Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import type { Exercise, LoggedSet } from '../db/types'
import { buildLiftProgress, liftChartRows, type LiftProgress } from '../lib/liftProgress'
import { loadSemantics, setKindOf } from '../lib/measurement'
import { AccessibleDialog } from './AccessibleDialog'
import { ExerciseArt } from './ExerciseArt'

const PREFERRED_LIFT = 'workout-tracker:stats:lift'
const COLORS = ['var(--color-accent)', '#ff756c', '#34d399', '#a78bfa', '#f472b6', '#fbbf24', '#22d3ee', '#a3e635']

function preferredLift() {
  try {
    return localStorage.getItem(PREFERRED_LIFT)
  } catch {
    return null
  }
}

function unit(lift: LiftProgress) {
  return lift.convention === 'total' ? 'lb' : loadSemantics(lift.convention).unitLabel
}

function dayLabel(day: number) {
  return format(day, isSameYear(day, new Date()) ? 'MMM d' : 'MMM d, yyyy')
}

export function LiftProgressCard({ sets, exercises }: {
  sets: LoggedSet[]
  exercises: Map<string, Exercise>
}) {
  const lifts = useMemo(() => buildLiftProgress(sets, exercises), [sets, exercises])
  const [preferred, setPreferred] = useState(preferredLift)
  const [comparisons, setComparisons] = useState<string[]>([])
  const [picker, setPicker] = useState<'primary' | 'compare' | null>(null)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const primary = lifts.find(l => l.exercise.id === preferred) ?? lifts[0]
  const selected = useMemo(() => primary ? [
    primary, ...lifts.filter(l => l !== primary && comparisons.includes(l.exercise.id)),
  ] : [], [lifts, primary, comparisons])

  function close() {
    setPicker(null)
    setQuery('')
  }

  function chooseLift(id: string) {
    if (picker === 'compare') {
      setComparisons(ids => ids.includes(id) ? ids.filter(other => other !== id) : [...ids, id])
      return
    }
    // Selecting one of the comparison lines swaps it with the main lift.
    setComparisons(ids => ids.map(other => other === id ? primary.exercise.id : other))
    setPreferred(id)
    try {
      localStorage.setItem(PREFERRED_LIFT, id)
    } catch {
      // Browsers with storage disabled can still switch lifts for this visit.
    }
    close()
  }

  const options = lifts.filter(lift =>
    (picker !== 'compare' || lift !== primary) &&
    lift.exercise.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const comparing = selected.length > 1
  return (
    <section aria-labelledby="lift-title">
      <div className="stats-heading flex items-center justify-between gap-2">
        <h2 id="lift-title">
          Estimated 1RM
        </h2>
        {lifts.length > 1 && (
          <button type="button" className="flex items-center gap-1 -my-3 min-h-11 text-sm font-medium text-accent"
            aria-haspopup="dialog" onClick={() => setPicker('compare')}>
            {!comparing && <Plus size={16} aria-hidden="true" />}
            {comparing ? 'Edit comparison' : 'Compare'}
          </button>
        )}
      </div>
      {!primary ? (
        <p className="text-sm text-fg-dim p-4 card">
          {sets.some(s => setKindOf(s) === 'working')
            ? 'No comparable weighted sets yet. Machine settings, assistance and added bodyweight have no one-rep max estimate. Compare reps at the same setting instead.'
            : 'Log a working set with a weight and reps to see your first estimate.'}
        </p>
      ) : (
        <div className="card stats-trend">
          <LatestEstimate lift={primary} onChoose={lifts.length > 1 ? () => setPicker('primary') : undefined} />
          <TrendChart selected={selected} />
        </div>
      )}
      <AccessibleDialog open={picker !== null} onClose={close} labelledBy="lift-picker-title" initialFocusRef={searchRef}
        overlayClassName="items-end justify-center top-[var(--app-viewport-top)]! h-[var(--app-viewport-height)]"
        className="bg-surface rounded-t-2xl w-full max-w-md max-h-[min(82dvh,100%)] flex flex-col p-4 pb-[max(1rem,var(--app-safe-area-bottom))]">
        <div className="flex items-center gap-3 mb-2">
          <h3 id="lift-picker-title" className="text-lg font-semibold flex-1">
            {picker === 'compare' ? 'Compare with' : 'Choose exercise'}
          </h3>
          <button type="button" onClick={close} aria-label={picker === 'compare' ? 'Done' : 'Close'}
            className="min-h-11 min-w-11 grid place-items-center text-accent">
            {picker === 'compare' ? 'Done' : <X aria-hidden="true" size={20} />}
          </button>
        </div>
        <input ref={searchRef} type="search" className="field mb-2 shrink-0" placeholder="Search exercises"
          aria-label="Search exercises" value={query} onChange={event => setQuery(event.target.value)} />
        <div className="overflow-y-auto overscroll-contain divide-y divide-border">
          {picker === 'compare' && comparing && (
            <button type="button" className="min-h-11 text-accent text-sm" onClick={() => setComparisons([])}>
              Clear comparison
            </button>
          )}
          {options.map(({ exercise }) => {
            const active = picker === 'compare' ? comparisons.includes(exercise.id) : primary?.exercise.id === exercise.id
            return (
              <button type="button" key={exercise.id} aria-pressed={active}
                className="w-full min-h-12 flex justify-between items-center gap-2 py-2 text-left"
                onClick={() => chooseLift(exercise.id)}>
                <ExerciseArt name={exercise.name} muscle={exercise.primaryMuscle} size={38} />
                <span className="flex-1 wrap-anywhere">{exercise.name}</span>
                {active && <Check size={19} aria-hidden="true" className="shrink-0 text-accent" />}
              </button>
            )
          })}
          {!options.length && <p className="text-sm text-fg-dim py-4">No matching exercises.</p>}
        </div>
      </AccessibleDialog>
    </section>
  )
}

function LatestEstimate({ lift, onChoose }: { lift: LiftProgress; onChoose?: () => void }) {
  const { day, estimate, set } = lift.days[lift.days.length - 1]
  const previous = lift.days.at(-2)
  const delta = previous && estimate - previous.estimate
  return (
    <div className="pb-3 nums" aria-live="polite" aria-atomic="true">
      <div className="relative flex items-center gap-3">
        <ExerciseArt name={lift.exercise.name} muscle={lift.exercise.primaryMuscle} size={43} />
        <div className="flex-1 min-w-0">
          <h3 className="text-[15px] font-medium tracking-tight text-fg-dim wrap-anywhere">
            {lift.exercise.name}
          </h3>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <div className="text-fg-faint">
              <span className="text-2xl leading-tight font-bold tracking-tight text-fg">{estimate}</span> {unit(lift)}
            </div>
            {previous && delta !== undefined && (
              <div className="text-xs text-fg-dim">
                <span className="font-semibold text-accent">
                  {delta === 0 ? 'No change' : `${delta > 0 ? '+' : ''}${delta} lb`}
                </span>{' '}
                since {dayLabel(previous.day)}
              </div>
            )}
          </div>
        </div>
        {onChoose && (
          <button type="button" onClick={onChoose} aria-haspopup="dialog"
            aria-label={`Choose exercise: ${lift.exercise.name}`}
            className="shrink-0 text-accent after:absolute after:inset-0">
            <ChevronDown size={20} aria-hidden="true" />
          </button>
        )}
      </div>
      <p className="text-[13px] text-fg-dim mt-2">
        {dayLabel(day)} · Best set of {set.weightLbs} {unit(lift)} × {set.reps} {set.reps === 1 ? 'rep' : 'reps'}
      </p>
    </div>
  )
}

function TrendChart({ selected }: { selected: LiftProgress[] }) {
  const chartGradient = useId()
  const rows = useMemo(() => liftChartRows(selected), [selected])
  const excluded = selected.reduce((sum, lift) => sum + lift.excluded, 0)
  return (
    <>
      {rows.length > 1 ? (
        <ResponsiveContainer width="100%" height={selected.length > 1 ? 220 : 166}>
          <AreaChart data={rows} margin={{ top: 9, right: 0, bottom: 0, left: 6 }}>
            <defs>
              <linearGradient id={chartGradient} x1="0" x2="0" y1="0" y2="1">
                <stop stopColor={COLORS[0]} stopOpacity={0.45} />
                <stop offset="1" stopColor={COLORS[0]} stopOpacity={0.025} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="var(--color-border)" strokeDasharray="3 3" />
            <XAxis dataKey="day" type="number" domain={['dataMin', 'dataMax']}
              tickFormatter={t => format(t, 'MMM d')} stroke="var(--color-fg-faint)" fontSize={11}
              tickLine={false} axisLine={false}
              interval="preserveStartEnd" minTickGap={28} />
            <YAxis stroke="var(--color-fg-faint)" fontSize={11} width={38} domain={['auto', 'auto']}
              orientation="right" tickLine={false} axisLine={false} />
            <Tooltip contentStyle={{ backgroundColor: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 12, fontSize: 12 }}
              labelFormatter={t => format(t as number, 'MMM d, yyyy')} />
            {selected.map((lift, i) => (
              <Area key={lift.exercise.id} dataKey={`lift${i}`} name={lift.exercise.name}
                fill={selected.length === 1 ? `url(#${chartGradient})` : 'none'} fillOpacity={1} baseValue="dataMin"
                unit={` ${unit(lift)}`} type="monotone" stroke={COLORS[i % COLORS.length]}
                strokeWidth={2.7} strokeDasharray={i % 2 ? '6 3' : undefined}
                dot={{ r: 2.5, fill: COLORS[i % COLORS.length] }} connectNulls isAnimationActive={false} />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      ) : selected.length === 1 && (
        <p className="text-sm text-fg-dim px-1 pb-3">
          Log this lift on another day to see your trend.
        </p>
      )}
      {selected.length > 1 && (
        <ul className="space-y-2 pb-3 px-1 text-xs" aria-label="Latest estimates">
          {selected.map((lift, i) => {
            const latest = lift.days[lift.days.length - 1]
            return (
              <li key={lift.exercise.id} className="flex items-baseline gap-2">
                <span aria-hidden="true" className="w-4 border-t-2 shrink-0 self-center"
                  style={{ borderColor: COLORS[i % COLORS.length], borderStyle: i % 2 ? 'dashed' : 'solid' }} />
                <span className="flex-1 wrap-anywhere">{lift.exercise.name}</span>
                <span className="text-fg-dim">{dayLabel(latest.day)}</span>
                <span className="nums max-w-[35%] text-right">{latest.estimate} {unit(lift)}</span>
              </li>
            )
          })}
        </ul>
      )}
      <table className="sr-only">
        <caption>Estimated one-rep max trend data</caption>
        <thead><tr>
          <th>Date</th>
          {selected.map(lift => <th key={lift.exercise.id}>{lift.exercise.name}</th>)}
        </tr></thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.day}>
              <td>{format(row.day, 'MMM d, yyyy')}</td>
              {selected.map((lift, i) => (
                <td key={lift.exercise.id}>
                  {row[`lift${i}`] === undefined ? 'No data' : `${row[`lift${i}`]} ${unit(lift)}`}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {excluded > 0 && (
        <p className="px-1 pb-2 text-xs text-fg-dim">
          {excluded} {excluded === 1 ? 'set excluded' : 'sets excluded'} because the load was recorded differently.
        </p>
      )}
      <details className="border-t border-border px-1 text-fg-dim text-xs">
        <summary className="flex items-center justify-between gap-2 min-h-11 cursor-pointer flex-wrap">
          <span>{dayLabel(rows[0].day)}{rows.length > 1 && ` – ${dayLabel(rows[rows.length - 1].day)}`}</span>
          <span className="underline underline-offset-2">How it’s calculated</span>
        </summary>
        <p className="pb-4 leading-relaxed">
          Each point is that day’s highest estimated one-rep max from a working set.
          The estimate uses weight and reps only. It can’t account for effort, fatigue or recovery.
          The change compares the two latest training days for the selected lift, rounded to whole pounds.
          Only sets recorded the same way as the latest working set are compared.
          Machine settings, assistance and added bodyweight have no estimate.
          {selected.some(lift => lift.convention === 'unknown') && ' Missing units are shown as assumed total pounds.'}
        </p>
      </details>
    </>
  )
}
