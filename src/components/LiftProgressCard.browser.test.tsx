/** @vitest-environment jsdom */
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { Exercise, LoggedSet } from '../db/types'
import { LiftProgressCard } from './LiftProgressCard'

const exercises = new Map<string, Exercise>()
for (const [id, name] of [['day', 'Bench Press'], ['row.1', 'Row'], ['curl', 'Curl']]) {
  exercises.set(id, {
    id, name, isCustom: true, primaryMuscle: 'back', secondaryMuscles: [],
    notes: '', defaultRestSeconds: 90, hiddenFromLibrary: false, createdAt: 0,
  })
}

function set(exerciseId: string, day: number, weightLbs: number, extra: Partial<LoggedSet> = {}): LoggedSet {
  return {
    exerciseId, weightLbs, id: exerciseId + day, loggedAt: new Date(2026, 10, day, 12).getTime(),
    workoutSessionId: String(day), setNumber: 1, reps: 9, rpe: null, loadConvention: 'total', ...extra,
  }
}

const sets = [
  set('day', 9, 140), set('day', 5, 135), set('day', 9, 205, { setKind: 'warmup' }),
  set('row.1', 7, 35, { loadConvention: 'per_dumbbell', reps: 10 }),
  set('row.1', 3, 30, { loadConvention: 'per_dumbbell', reps: 10 }),
  set('curl', 2, 60, { reps: 6 }),
]

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.removeItem('workout-tracker:stats:lift')
})

it('shows the best working set and compares days for the main lift only', async () => {
  const user = userEvent.setup()
  render(<LiftProgressCard sets={sets} exercises={exercises} />)
  expect(screen.getByText('182')).toBeTruthy()
  expect(screen.getByText(/Best set of 140 lb × 9 reps/)).toBeTruthy()
  expect(screen.getByText('+6 lb').parentElement?.textContent).toContain('since Nov 5')
  await user.click(screen.getByRole('button', { name: 'Compare' }))
  await user.click(screen.getByRole('button', { name: 'Row' }))
  await user.click(screen.getByRole('button', { name: 'Done' }))
  const table = within(screen.getByRole('table'))
  expect(table.getByRole('row', { name: /Nov 7, 2026 No data 47 lb per dumbbell/ })).toBeTruthy()
  expect(table.getByRole('row', { name: /Nov 9, 2026 182 lb No data/ })).toBeTruthy()
  expect(screen.getByText('+6 lb').parentElement?.textContent).toContain('since Nov 5')
  await user.click(screen.getByText('Edit comparison'))
  await user.click(screen.getByText('Clear comparison'))
  await user.keyboard('{Escape}')
  expect(table.queryByText('Row')).toBeNull()
})

it('filters the picker and remembers the preferred lift, falling back when it is missing', async () => {
  const user = userEvent.setup()
  const view = render(<LiftProgressCard sets={sets} exercises={exercises} />)
  await user.click(screen.getByRole('button', { name: 'Choose exercise: Bench Press' }))
  await user.type(screen.getByRole('searchbox'), 'ro')
  expect(within(screen.getByRole('dialog')).queryByText('Curl')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Row' }))
  view.unmount()
  const next = render(<LiftProgressCard sets={sets} exercises={exercises} />)
  expect(screen.getByText('+7 lb')).toBeTruthy()
  expect(screen.getByText(/Best set of 35 lb per dumbbell/)).toBeTruthy()
  next.rerender(<LiftProgressCard sets={sets.filter(s => s.exerciseId !== 'row.1')} exercises={exercises} />)
  expect(screen.getByText('+6 lb')).toBeTruthy()
})

it('keeps the picker usable without storage and never infers a change from one day', async () => {
  const user = userEvent.setup()
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('unavailable') })
  render(<LiftProgressCard sets={sets} exercises={exercises} />)
  await user.click(screen.getByRole('button', { name: /Choose exercise/ }))
  await user.click(screen.getByRole('button', { name: 'Curl' }))
  expect(screen.getByText('72')).toBeTruthy()
  expect(screen.queryByText(/since /)).toBeNull()
  expect(screen.getByText(/another day/)).toBeTruthy()
})

it('excludes incompatible earlier units, including assumed units, and never falls back from a machine', () => {
  const history = [
    set('day', 1, 135), set('day', 2, 140, { loadConvention: 'unknown' }),
    set('day', 3, 30, { loadConvention: 'per_dumbbell', reps: 10 }),
  ]
  const view = render(<LiftProgressCard sets={history} exercises={exercises} />)
  expect(screen.getByText('40')).toBeTruthy()
  expect(screen.getByText(/2 sets excluded/)).toBeTruthy()
  expect(screen.queryByText(/since /)).toBeNull()
  const changed = [...history, set('day', 4, 8, { loadConvention: 'machine_setting' })]
  view.rerender(<LiftProgressCard sets={changed} exercises={exercises} />)
  expect(screen.getByText(/Machine settings/)).toBeTruthy()
  expect(screen.queryByRole('table')).toBeNull()
})

it('uses the strongest raw set before rounding, even for estimates that display equally', () => {
  const sameDay = [set('day', 7, 100, { reps: 6 }), set('day', 7, 100.25, { reps: 6, setNumber: 2 })]
  render(<LiftProgressCard sets={sameDay} exercises={exercises} />)
  expect(screen.getByText(/Best set of 100.25 lb/)).toBeTruthy()
  expect(screen.queryByText(/since /)).toBeNull()
})

it('distinguishes a decrease, a flat estimate and a first training day', () => {
  const history = [set('day', 1, 115, { reps: 8 }), set('day', 2, 110)]
  const view = render(<LiftProgressCard sets={history} exercises={exercises} />)
  expect(screen.getByText('-3 lb')).toBeTruthy()
  view.rerender(<LiftProgressCard sets={[...history, set('day', 3, 110)]} exercises={exercises} />)
  expect(screen.getByText('No change')).toBeTruthy()
  view.rerender(<LiftProgressCard sets={[]} exercises={exercises} />)
  expect(screen.getByText(/Log a working set/)).toBeTruthy()
})
