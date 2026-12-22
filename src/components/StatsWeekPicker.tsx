import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { endOfWeek, format, isSameMonth, isSameYear, startOfWeek, subWeeks } from 'date-fns'
import { CalendarDays, Check, ChevronDown, RotateCcw } from 'lucide-react'
import type { LoggedSet } from '../db/types'
import { setKindOf } from '../lib/measurement'
import { WEEK_OPTIONS, WEEKDAYS } from '../lib/trainingProgress'

const PAGE_SIZE = 12

function weekLabel(start: number, today: number) {
  const end = endOfWeek(start, WEEK_OPTIONS)
  const first = format(start, isSameYear(start, end) ? 'MMM d' : 'MMM d, yyyy')
  const last = format(end, isSameMonth(start, end) ? 'd' : 'MMM d')
  const year = isSameYear(start, today) && isSameYear(end, today) ? '' : format(end, ', yyyy')
  return `${first} – ${last}${year}`
}

interface Props {
  today: number
  week: number
  sets: LoggedSet[]
  onSelect: (week: number) => void
}

export function StatsWeekPicker({ today, week, sets, onSelect }: Props) {
  const [open, setOpen] = useState(false)
  const [limit, setLimit] = useState(PAGE_SIZE)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const selected = useRef<HTMLButtonElement>(null)
  const firstAdded = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const current = startOfWeek(today, WEEK_OPTIONS).getTime()
  const label = weekLabel(week, today)

  const activity = useMemo(() => {
    const weeks = new Map<number, { sessions: Set<string>; days: Set<number> }>()
    for (const set of sets) {
      if (setKindOf(set) !== 'working') continue
      const start = startOfWeek(set.loggedAt, WEEK_OPTIONS).getTime()
      const row = weeks.get(start) ?? { sessions: new Set<string>(), days: new Set<number>() }
      row.sessions.add(set.workoutSessionId)
      row.days.add(new Date(set.loggedAt).getDay())
      weeks.set(start, row)
    }
    return weeks
  }, [sets])

  useLayoutEffect(() => {
    if (!open) return
    selected.current?.focus({ preventScroll: true })
    selected.current?.scrollIntoView?.({ block: 'nearest' })
  }, [open])

  useLayoutEffect(() => {
    if (limit > PAGE_SIZE) firstAdded.current?.focus()
  }, [limit])

  useEffect(() => {
    if (!open) return
    function dismiss(event: Event) {
      const target = event.target as Node
      // Safari focuses the scroll container on mouse-down, before the button click.
      if (event.type === 'focusin' && target.contains(root.current)) return
      if (!root.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('focusin', dismiss)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('focusin', dismiss)
    }
  }, [open])

  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }

  function choose(start: number) {
    onSelect(start)
    close()
  }

  return (
    <div
      className="week-picker"
      ref={root}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') close()
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="week-trigger"
        aria-label={`Choose week, ${label}`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(!open)}
      >
        <CalendarDays size={15} aria-hidden />
        {label}
        <ChevronDown size={15} aria-hidden />
      </button>
      {open && (
        <div id={panelId} className="week-panel" role="group" aria-label="Choose week">
          <div className="week-panel-title">
            <strong>Choose week</strong>
            {week !== current && (
              <button type="button" onClick={() => choose(current)}>
                <RotateCcw size={14} aria-hidden /> This week
              </button>
            )}
          </div>
          <div
            className="week-list"
            onKeyDown={(event) => {
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
              event.preventDefault()
              const target = event.target as HTMLElement
              const next =
                event.key === 'ArrowDown' ? target.nextElementSibling : target.previousElementSibling
              if (next instanceof HTMLButtonElement) next.focus()
            }}
          >
            {Array.from({ length: limit }, (_, index) => {
              const start = subWeeks(current, index).getTime()
              const row = activity.get(start)
              const count = row?.sessions.size ?? 0
              return (
                <button
                  key={start}
                  ref={week === start ? selected : index === limit - PAGE_SIZE ? firstAdded : undefined}
                  type="button"
                  className="week-option"
                  aria-pressed={week === start}
                  onClick={() => choose(start)}
                >
                  <span>
                    <strong>{weekLabel(start, today)}</strong>
                    <small>
                      {index === 0 ? 'This week · ' : index === 1 ? 'Last week · ' : ''}
                      {count} session{count === 1 ? '' : 's'}
                    </small>
                  </span>
                  <span className="week-dots" aria-hidden>
                    {WEEKDAYS.map((_, day) => (
                      <i key={day} className={row?.days.has(day) ? 'trained' : ''} />
                    ))}
                  </span>
                  <span className="week-check">
                    {week === start && <Check size={17} strokeWidth={2.6} />}
                  </span>
                </button>
              )
            })}
            <button type="button" className="week-earlier" onClick={() => setLimit(limit + PAGE_SIZE)}>
              Earlier weeks <ChevronDown size={15} aria-hidden />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
