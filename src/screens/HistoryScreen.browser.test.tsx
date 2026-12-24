/** @vitest-environment jsdom */
import 'fake-indexeddb/auto'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { db } from '../db/schema'
import { HistoryScreen } from './HistoryScreen'

afterEach(() => vi.useRealTimers())

it('starts streak weeks on Monday and keeps the monthly calendar on Sunday', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-21T12:00:00'))
  const time = Date.parse('2026-12-20T08:00:00')
  await db.workoutSessions.put({
    id: 'sunday',
    name: 'Sunday workout',
    sessionTemplateId: null,
    programId: null,
    programName: null,
    exerciseSnapshot: [],
    startedAt: time,
    completedAt: time,
  })
  await db.loggedSets.put({
    id: 'set',
    exerciseId: 'press',
    workoutSessionId: 'sunday',
    setNumber: 1,
    weightLbs: 100,
    reps: 8,
    rpe: null,
    loggedAt: time,
  })
  const user = userEvent.setup()
  render(
    <MemoryRouter initialEntries={['/history?view=consistency']}>
      <HistoryScreen />
    </MemoryRouter>,
  )
  const grid = within(await screen.findByRole('region', { name: 'Last 12 weeks' }))
  const summary = within(grid.getByRole('group', { name: 'Consistency summary' }))
  expect(summary.getByText('Workouts')).toBeTruthy()
  expect(summary.getByText('Streak')).toBeTruthy()
  expect(summary.queryByText('Sets')).toBeNull()
  expect(grid.getByRole('option', { name: 'Sets' })).toBeTruthy()
  const average = summary.getByRole('group', { name: 'Average workouts per week' })
  expect(within(average).getByText('Avg')).toBeTruthy()
  expect(average.querySelector('b')?.textContent).toBe('0.1/wk')
  const days = grid.getAllByRole('button')
  expect(days).toHaveLength(84)
  expect(days[0].getAttribute('aria-label')).toMatch(/^Monday, October 5/)
  expect(days.at(-1)?.getAttribute('aria-label')).toMatch(/^Sunday, December 27/)
  const sunday = grid.getByRole('button', { name: /^Sunday, December 20/ })
  expect(sunday.getAttribute('aria-pressed')).toBe('true')
  expect(sunday.getAttribute('data-level')).toBe('1')
  expect(screen.getByRole('link', { name: /Sunday workout/ }).getAttribute('href')).toBe(
    '/history/sunday',
  )
  await user.selectOptions(grid.getByRole('combobox'), 'Days')
  expect(sunday.getAttribute('data-level')).toBe('4')
  expect(average.querySelector('b')?.textContent).toBe('0.1/wk')
  await user.click(grid.getByRole('button', { name: /^Monday, December 21/ }))
  expect(screen.getByText('No completed workouts.')).toBeTruthy()
  await user.click(screen.getByRole('button', { name: 'Calendar' }))
  await screen.findByRole('button', { name: 'Previous month' })
  expect(screen.getAllByRole('button', { name: /workouts?$/ })[0].getAttribute('aria-label')).toMatch(
    /^Sunday, November 29/,
  )
})
