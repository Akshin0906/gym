/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { db } from '../db/schema'
import { createCustomExercise } from '../db/repositories/exercises'
import {
  addSessionTemplate,
  addTemplateExercise,
  createProgram,
  setProgramActive,
} from '../db/repositories/programs'
import {
  endSession,
  getSession,
  logSet,
  recordPreWorkoutCheckIn,
  startSession,
} from '../db/repositories/sessions'
import { syncPendingLocalChanges } from '../lib/cloud'
import { useActiveWorkout } from '../store/activeWorkout'
import { ActiveWorkoutScreen } from '../screens/ActiveWorkoutScreen'

vi.mock('../lib/cloud', async () => {
  const actual = await vi.importActual<typeof import('../lib/cloud')>(
    '../lib/cloud',
  )
  return {
    ...actual,
    isCloudConfigured: () => false,
    syncPendingLocalChanges: vi.fn().mockResolvedValue('not_paired'),
  }
})

async function seed(): Promise<{ sessionId: string }> {
  const exerciseId = await createCustomExercise({
    name: 'Cable Lateral Raise',
    primaryMuscle: 'shoulders',
    secondaryMuscles: [],
    notes: '',
    defaultRestSeconds: 75,
    hiddenFromLibrary: false,
  })
  const programId = await createProgram('Upper/Lower')
  const templateId = await addSessionTemplate(programId, 'Upper A')
  await addSessionTemplate(programId, 'Lower A')
  await addTemplateExercise({
    sessionTemplateId: templateId,
    exerciseId,
    targetSets: 3,
    targetRepRange: '12-15',
  })
  await setProgramActive(programId)
  const template = (await db.sessionTemplates.get(templateId))!
  const program = { ...(await db.programs.get(programId))!, isActive: true }

  // An earlier completed run of the same template, so phase 2 has something
  // to compare against and phase 1 has something it must NOT show.
  const previousId = await startSession(template, program)
  await recordPreWorkoutCheckIn(previousId, 7)
  await logSet({
    sessionId: previousId,
    exerciseId,
    weightLbs: 20,
    reps: 12,
    rpe: null,
    setKind: 'working',
  })
  await endSession(previousId)

  const sessionId = await startSession(template, program)
  await recordPreWorkoutCheckIn(sessionId, 7)
  for (const reps of [13, 14]) {
    await logSet({
      sessionId,
      exerciseId,
      weightLbs: 20,
      reps,
      rpe: null,
      setKind: 'working',
    })
  }
  return { sessionId }
}

function renderApp() {
  const router = createMemoryRouter(
    [
      { path: '/workout', element: <ActiveWorkoutScreen /> },
      { path: '/', element: <p>Today screen</p> },
      { path: '/history', element: <p>History screen</p> },
      { path: '/history/:sessionId', element: <p>Session detail</p> },
      { path: '/preview/:templateId', element: <p>Preview screen</p> },
    ],
    { initialEntries: ['/preview/upper', '/workout'] },
  )
  render(<RouterProvider router={router} />)
  return router
}

async function endWorkout() {
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: /End/ }))
  await screen.findByText('Workout saved')
  return user
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
  localStorage.clear()
  useActiveWorkout.setState({ sessionId: null })
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  vi.mocked(syncPendingLocalChanges).mockClear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Post-workout flow (browser)', () => {
  it('shows the facts and no comparison during the check-in', async () => {
    const { sessionId } = await seed()
    useActiveWorkout.setState({ sessionId })
    renderApp()
    await endWorkout()

    expect(await screen.findByText('of 3 planned')).toBeTruthy()
    expect(screen.getByText('Duration')).toBeTruthy()
    expect(screen.getByText('Working sets')).toBeTruthy()
    expect(screen.getByText('Volume')).toBeTruthy()
    // 20 x 13 + 20 x 14, the same figure the workout strip showed.
    expect(screen.getByText((540).toLocaleString())).toBeTruthy()

    expect(screen.queryByText(/Compared with your last/)).toBeNull()
    expect(screen.queryByText('Same as last')).toBeNull()
    expect(screen.queryByText('Top sets')).toBeNull()
    expect(screen.queryByText('Bests today')).toBeNull()

    const save = screen.getByRole('button', { name: /Save and see summary/ })
    expect((save as HTMLButtonElement).disabled).toBe(true)
    expect((await getSession(sessionId))?.completedAt).not.toBeNull()
    expect(syncPendingLocalChanges).toHaveBeenCalledWith('workout_completed')
  })

  it('saves the check-in, including a pain follow-up, then shows the summary', async () => {
    const { sessionId } = await seed()
    useActiveWorkout.setState({ sessionId })
    renderApp()
    const user = await endWorkout()

    await user.click(screen.getByRole('radio', { name: '4 of 5 — Above' }))
    await user.click(screen.getByRole('radio', { name: '7 of 10 — Very hard' }))
    const save = screen.getByRole('button', { name: /Save and see summary/ })
    await user.click(screen.getByRole('radio', { name: 'Yes' }))
    // "Yes" alone is not an answer; the follow-up is required.
    expect((save as HTMLButtonElement).disabled).toBe(true)
    expect(
      screen.getByText('Don’t count normal effort or muscle burn.'),
    ).toBeTruthy()
    await user.click(
      screen.getByRole('radio', { name: 'Reduced or modified it' }),
    )
    expect((save as HTMLButtonElement).disabled).toBe(false)
    await user.click(save)

    expect(await screen.findByText('Workout complete')).toBeTruthy()
    expect((await getSession(sessionId))?.postWorkoutFeedback).toEqual({
      version: 2,
      performance: 4,
      sessionRpe: 7,
      painImpact: 'modified',
    })
    expect(syncPendingLocalChanges).toHaveBeenCalledTimes(2)

    expect(await screen.findByText(/Compared with your last Upper A/)).toBeTruthy()
    expect(screen.getByText('+1')).toBeTruthy()
    expect(screen.getByText('Check-in saved')).toBeTruthy()
    expect(
      screen.getByText('Above expected · Effort 7 · Pain, reduced or modified it'),
    ).toBeTruthy()
    expect(screen.getByText('Top sets')).toBeTruthy()
    expect(screen.queryByText('Bests today')).toBeNull()
    expect(screen.getByRole('img', { name: 'Up from last time' })).toBeTruthy()
    expect(screen.getByText('1 planned set wasn’t logged')).toBeTruthy()
    expect(screen.getByText('Lower A')).toBeTruthy()

    // Edit returns to the check-in with the answers prefilled.
    await user.click(screen.getByRole('button', { name: 'Edit check-in' }))
    expect(
      (screen.getByRole('radio', { name: '4 of 5 — Above' }) as HTMLInputElement)
        .checked,
    ).toBe(true)
    expect(
      (
        screen.getByRole('radio', {
          name: 'Reduced or modified it',
        }) as HTMLInputElement
      ).checked,
    ).toBe(true)
  })

  it('skips to the summary without storing a check-in, and Done goes to Today', async () => {
    const { sessionId } = await seed()
    useActiveWorkout.setState({ sessionId })
    const router = renderApp()
    const user = await endWorkout()

    await user.click(screen.getByRole('button', { name: 'Skip to summary' }))
    expect(await screen.findByText('Workout complete')).toBeTruthy()
    expect(screen.getByText('Check-in skipped')).toBeTruthy()
    expect((await getSession(sessionId))?.postWorkoutFeedback ?? null).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(await screen.findByText('Today screen')).toBeTruthy()
    expect(useActiveWorkout.getState().sessionId).toBeNull()
  })

  it('records and clears an unfinished-set reason from the summary', async () => {
    const { sessionId } = await seed()
    useActiveWorkout.setState({ sessionId })
    renderApp()
    const user = await endWorkout()
    await user.click(screen.getByRole('button', { name: 'Skip to summary' }))

    const chip = await screen.findByRole('button', { name: 'Ran out of time' })
    await user.click(chip)
    await waitFor(async () =>
      expect((await getSession(sessionId))?.unfinishedWork?.reason).toBe('time'),
    )
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    await user.click(chip)
    await waitFor(async () =>
      expect((await getSession(sessionId))?.unfinishedWork).toBeNull(),
    )
  })

  it('keeps a completed workout closed on browser Back and Forward', async () => {
    const { sessionId } = await seed()
    useActiveWorkout.setState({ sessionId })
    const router = renderApp()
    const user = await endWorkout()
    await user.click(screen.getByRole('button', { name: 'Skip to summary' }))
    await screen.findByText('Workout complete')
    const finished = await getSession(sessionId)
    expect(finished?.completedAt).toEqual(expect.any(Number))

    await act(() => router.navigate(-1))
    await screen.findByText('Preview screen')
    await act(() => router.navigate(1))
    await screen.findByText('Today screen')
    expect(screen.queryByRole('button', { name: /End/ })).toBeNull()
    expect(useActiveWorkout.getState().sessionId).toBeNull()
    expect(await getSession(sessionId)).toEqual(finished)
  })

  it('opens history when a stale active ID points to a completed workout', async () => {
    const { sessionId } = await seed()
    await endSession(sessionId)
    useActiveWorkout.setState({ sessionId })
    const router = renderApp()

    await screen.findByText('Session detail')
    expect(router.state.location.pathname).toBe(`/history/${sessionId}`)
    expect(useActiveWorkout.getState().sessionId).toBeNull()
    expect(screen.queryByRole('button', { name: /End/ })).toBeNull()
  })
})
