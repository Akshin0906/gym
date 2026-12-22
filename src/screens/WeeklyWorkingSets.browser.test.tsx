/** @vitest-environment jsdom */
import 'fake-indexeddb/auto'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { db } from '../db/schema'
import { StatsScreen } from './StatsScreen'

afterEach(() => vi.useRealTimers())

it('shows four contiguous weeks of working sets per muscle and excludes warm-ups from the map', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-25T14:00:00'))
  const earlier = Date.parse('2026-11-04T12:00:00')
  const recent = Date.parse('2026-11-25T12:00:00')
  await db.exercises.add({
    id: 'press', name: 'Press', primaryMuscle: 'chest', secondaryMuscles: ['triceps'],
    isCustom: true, hiddenFromLibrary: false, notes: '', defaultRestSeconds: 90, createdAt: earlier,
  })
  const set = {
    exerciseId: 'press', workoutSessionId: 'recent', setNumber: 1, loggedAt: recent,
    weightLbs: 60, reps: 8, rpe: null, loadConvention: 'total', setKind: 'working',
  } as const
  await db.loggedSets.bulkAdd([
    { ...set, id: 'first', workoutSessionId: 'earlier', loggedAt: earlier },
    { ...set, id: 'warmup', setKind: 'warmup', weightLbs: 30 },
    { ...set, id: 'last', setNumber: 2 },
  ])

  render(<MemoryRouter><StatsScreen /></MemoryRouter>)
  const table = within(await screen.findByRole('table', { name: /weekly working-set counts/i }))
  expect(table.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
    'Muscle', '11/1', '11/8', '11/15', '11/22',
  ])
  const counts = (name: RegExp) => within(table.getByRole('row', { name }))
    .getAllByRole('cell').map((cell) => cell.textContent)
  expect(counts(/^Chest /)).toEqual(['1', '–', '–', '1'])
  expect(counts(/^Triceps /)).toEqual(['0 +1', '–', '–', '0 +1'])
  expect(screen.getByText('1 direct set')).toBeTruthy()
  expect(screen.queryByText('Volume')).toBeNull()
  expect(screen.queryByRole('heading', { name: /weekly volume/i })).toBeNull()
  expect(screen.queryByRole('table', { name: /weekly lifting volume/i })).toBeNull()
  expect(screen.queryByText('Total lifted')).toBeNull()
})
