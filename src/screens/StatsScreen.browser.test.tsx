/** @vitest-environment jsdom */
import 'fake-indexeddb/auto'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ExerciseDetailOverlay } from '../components/ExerciseDetailOverlay'
import { db } from '../db/schema'
import { buildExportPayload, importPayload } from '../db/repositories/exportImport'
import { loadWorkoutSummary } from '../db/repositories/workoutSummary'
import type { DumbbellCount, LoggedSet, WorkoutSession } from '../db/types'
import { StatsScreen } from './StatsScreen'

const earlier = new Date('2026-11-24T12:00:00').getTime()
const latest = new Date('2026-11-25T12:00:00').getTime()

function session(id: string, time: number, count: DumbbellCount): WorkoutSession {
  return {
    id, name: 'Workout', sessionTemplateId: null, programId: null, programName: null,
    startedAt: time, completedAt: time,
    exerciseSnapshot: [{
      exerciseId: 'row', order: 0, targetSets: 2, targetRepRange: '10',
      loadConvention: 'per_dumbbell', dumbbellCount: count,
    }],
  }
}

function loggedSet(id: string, workoutSessionId: string, loggedAt: number): LoggedSet {
  return {
    id, workoutSessionId, exerciseId: 'row', setNumber: 1,
    weightLbs: 30, reps: 10, rpe: null, loggedAt,
  }
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-25T14:00:00'))
  await Promise.all(db.tables.map((table) => table.clear()))
  const payload = await buildExportPayload()
  payload.data.exercises = [{
    id: 'row', name: 'My row', isCustom: true, primaryMuscle: 'back',
    secondaryMuscles: [], createdAt: earlier, notes: '',
    hiddenFromLibrary: false, defaultRestSeconds: 90,
    measurement: { loadConvention: 'machine_setting' },
  }]
  payload.data.workoutSessions = [session('single', earlier, 1), session('pair', latest, 2)]
  payload.data.loggedSets = [
    loggedSet('single-set', 'single', earlier),
    loggedSet('pair-set', 'pair', latest),
    { ...loggedSet('own-count', 'pair', latest), setNumber: 2, loadConvention: 'per_dumbbell', dumbbellCount: 1 },
  ]
  await importPayload(JSON.stringify(payload))
})

afterEach(() => vi.useRealTimers())

it('renders stats from stored workouts without network access', async () => {
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  try {
    render(<MemoryRouter><StatsScreen /></MemoryRouter>)
    await screen.findByRole('heading', { name: 'Estimated 1RM' })
    expect(screen.queryByRole('heading', { name: 'Recovery' })).toBeNull()
    expect(request).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('keeps completed workout volume and removes the weekly total from Stats', async () => {
  const single = await loadWorkoutSummary('single')
  const pair = await loadWorkoutSummary('pair')
  expect(single.facts.volume.tonnage).toBe(300)
  expect(pair.facts.volume.tonnage).toBe(900)

  render(<MemoryRouter><StatsScreen /></MemoryRouter>)
  await screen.findByRole('heading', { name: 'Muscle heatmap' })
  expect(screen.queryByText('Volume')).toBeNull()
  expect(screen.queryByText(/lb·reps/)).toBeNull()
  expect(screen.getByText('3 direct sets')).toBeTruthy()
  const sets = screen.getByRole('table', { name: /Weekly working-set counts/ })
  const muscleRow = within(sets).getByRole('row', { name: /^Back / })
  expect(within(muscleRow).getByText('3')).toBeTruthy()
  expect(await db.loggedSets.get('pair-set')).not.toHaveProperty('loadConvention')
})

it('uses the previous workout’s saved count and the set’s own override for exercise detail', async () => {
  render(
    <MemoryRouter>
      <ExerciseDetailOverlay
        exerciseId="row" currentSessionId="next-workout" sessionExerciseIds={['row']}
        onClose={() => {}} onSwapped={() => {}}
      />
    </MemoryRouter>,
  )
  expect(await screen.findByText(/900 lb·reps/)).toBeTruthy()
})

it('lets the map and muscle list select the same exercise breakdown', async () => {
  const user = userEvent.setup()
  render(<MemoryRouter><StatsScreen /></MemoryRouter>)
  const map = within(await screen.findByRole('region', { name: 'Muscle heatmap' }))
  expect(map.getByText('My row')).toBeTruthy()
  await user.click(map.getByRole('button', { name: 'Next muscle' }))
  expect(map.queryByText('My row')).toBeNull()
  await user.click(map.getByRole('button', { name: 'All muscles' }))
  await user.click(map.getByRole('button', { name: /^Back/ }))
  expect(map.getByText('My row')).toBeTruthy()
  await user.click(map.getByRole('button', { name: 'Show map' }))
  expect(map.getByText('3 direct sets')).toBeTruthy()
})
