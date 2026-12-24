/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { db } from '../db/schema'
import { createCustomExercise } from '../db/repositories/exercises'
import {
  createProgram,
  addSessionTemplate,
  addTemplateExercise,
  setProgramActive,
} from '../db/repositories/programs'
import { endSession, recordPreWorkoutCheckIn, startSession } from '../db/repositories/sessions'
import { useActiveWorkout } from '../store/activeWorkout'
import { TodayScreen } from './TodayScreen'

const navigate = vi.fn()
vi.mock('react-router', async () => {
  const actual = await vi.importActual<typeof import('react-router')>(
    'react-router',
  )
  return { ...actual, useNavigate: () => navigate }
})

// Isolate navigation and workout entry from cloud sync.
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

function renderToday() {
  return render(
    <MemoryRouter>
      <TodayScreen />
    </MemoryRouter>,
  )
}

async function addMovement(templateId: string, name: string, targetSets: number, targetRepRange: string) {
  const exerciseId = await createCustomExercise({
    name,
    primaryMuscle: 'chest',
    secondaryMuscles: [],
    notes: '',
    defaultRestSeconds: 90,
    hiddenFromLibrary: false,
  })
  await addTemplateExercise({
    sessionTemplateId: templateId,
    exerciseId,
    targetSets,
    targetRepRange,
  })
}

async function createPlan() {
  const programId = await createProgram('Upper / Lower')
  const templateId = await addSessionTemplate(programId, 'Upper A')
  await addMovement(templateId, 'Incline press', 3, '8–12')
  await addMovement(templateId, 'Cable fly', 2, '')
  await setProgramActive(programId)
  return { programId, templateId }
}

// Reads the rendered DOM order of the main cards, which is the actual claim:
// the workout has to come before the Coach and note cards.
function cardOrder(): string[] {
  const order: string[] = []
  const root = document.body
  const primary = root.querySelector('#today-primary-heading')
  const coach = screen.queryByRole('button', { name: /ask coach/i })
  const note = screen.queryByRole('button', { name: /add coach note/i })
  const nodes: Array<[string, Element | null]> = [
    ['primary', primary],
    ['coach', coach],
    ['note', note],
  ]
  const present = nodes.filter((entry): entry is [string, Element] =>
    entry[1] !== null,
  )
  present.sort((a, b) =>
    a[1].compareDocumentPosition(b[1]) & Node.DOCUMENT_POSITION_FOLLOWING
      ? -1
      : 1,
  )
  for (const [name] of present) order.push(name)
  return order
}

beforeEach(async () => {
  navigate.mockReset()
  useActiveWorkout.setState({ sessionId: null })
  await Promise.all(db.tables.map((table) => table.clear()))
  localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Today screen (browser)', () => {
  it('moves the streak card to a fresh Monday–Sunday week on resume', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-20T18:00:00'))
    renderToday()
    const sunday = await screen.findByLabelText('Sunday, December 20, 0 workouts')
    expect(sunday.querySelector('[aria-current="date"]')).toBeTruthy()

    vi.setSystemTime(new Date('2026-12-21T08:00:00'))
    document.dispatchEvent(new Event('visibilitychange'))
    const monday = await screen.findByLabelText('Monday, December 21, 0 workouts')
    expect(monday.querySelector('[aria-current="date"]')).toBeTruthy()
    expect(screen.queryByLabelText('Sunday, December 20, 0 workouts')).toBeNull()
    expect(screen.getByLabelText('Sunday, December 27, 0 workouts')).toBeTruthy()
    const labels = document.querySelectorAll('.streak-week small')
    expect(Array.from(labels, day => day.textContent)).toEqual(['M', 'T', 'W', 'T', 'F', 'S', 'S'])
  })

  it('previews the ordered targets and starts the template with its check-in still pending', async () => {
    const { programId, templateId } = await createPlan()
    renderToday()
    const start = await screen.findByRole('button', { name: 'Start workout' })
    expect(screen.getByText('Upper / Lower')).toBeTruthy()
    await userEvent.click(screen.getByText('2 exercises · 5 sets'))
    const rows = within(screen.getByRole('list', { name: 'Planned exercises' })).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByText('Incline press')).toBeTruthy()
    expect(within(rows[0]).getByText('3 × 8–12')).toBeTruthy()
    expect(within(rows[1]).getByText('Cable fly')).toBeTruthy()
    expect(within(rows[1]).getByText('2 sets')).toBeTruthy()
    expect(await db.workoutSessions.count()).toBe(0)

    await userEvent.click(start)
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/workout'))
    expect(navigate).toHaveBeenCalledTimes(1)
    const workouts = await db.workoutSessions.toArray()
    expect(workouts).toHaveLength(1)
    expect(workouts[0]).toMatchObject({
      id: useActiveWorkout.getState().sessionId,
      sessionTemplateId: templateId,
      programId,
      preWorkoutCheckIn: null,
      completedAt: null,
      exerciseSnapshot: [{ targetSets: 3 }, { targetSets: 2 }],
    })
  })

  it('keeps the device indicator in the header and both Coach actions available', async () => {
    await createPlan()
    renderToday()
    const header = screen.getByRole('banner')
    expect(await within(header).findByRole('button', { name: 'On this device only' })).toBeTruthy()
    expect(within(header).getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('/settings')
    await screen.findByRole('button', { name: 'Add Coach note' })
    expect(cardOrder()).toEqual(['primary', 'coach', 'note'])
    await userEvent.click(screen.getByRole('button', { name: 'Add Coach note' }))
    expect(screen.getByRole('textbox')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Ask Coach' }))
    expect(navigate).toHaveBeenCalledWith('/coach')
  })

  it('keeps a long plan compact and reveals the remaining prescriptions on request', async () => {
    const { templateId } = await createPlan()
    for (const name of ['Chest press', 'Push-up', 'Machine fly']) {
      await addMovement(templateId, name, 1, '10')
    }
    renderToday()
    await userEvent.click(await screen.findByText('5 exercises · 8 sets'))
    const expand = await screen.findByRole('button', { name: 'Show all 5 exercises' })
    expect(screen.queryByText('Machine fly')).toBeNull()
    expect(screen.getByRole('button', { name: 'Start workout' })).toBeTruthy()
    await userEvent.click(expand)
    expect(screen.getByText('Machine fly')).toBeTruthy()
    expect(expand.getAttribute('aria-expanded')).toBe('true')
    await userEvent.click(expand)
    expect(screen.queryByText('Machine fly')).toBeNull()
  })

  it('rotates to the next plan and preserves previews for alternate sessions', async () => {
    const { programId, templateId } = await createPlan()
    const nextId = await addSessionTemplate(programId, 'Lower A')
    await addMovement(nextId, 'Squat', 1, '5')
    const template = await db.sessionTemplates.get(templateId)
    const program = await db.programs.get(programId)
    const active = await startSession(template!, { ...program!, isActive: true })
    await recordPreWorkoutCheckIn(active, null)
    await endSession(active)
    renderToday()
    await screen.findByRole('heading', { name: 'Lower A' })
    expect(screen.getByText('Upper / Lower')).toBeTruthy()
    expect(screen.getByText('1 exercise · 1 set')).toBeTruthy()
    const picker = screen.getByText('Or choose a session')
    expect(picker.closest('details')?.open).toBe(false)
    await userEvent.click(picker)
    expect(picker.closest('details')?.open).toBe(true)
    expect(await screen.findByText('Incline press, Cable fly')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Upper A' }))
    expect(navigate).toHaveBeenCalledWith(`/preview/${templateId}`)
    expect(await db.workoutSessions.count()).toBe(1)
  })

  it('never replaces an unfinished workout from a stale plan without confirmation', async () => {
    await createPlan()
    renderToday()
    const start = await screen.findByRole('button', { name: 'Start workout' })
    const other = await startSession(null, null)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await userEvent.click(start)
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    expect(navigate).not.toHaveBeenCalled()
    expect((await db.workoutSessions.get(other))?.completedAt).toBeNull()
    expect(start.matches(':disabled')).toBe(false)
  })

  it('refreshes a stale suggestion when the active program changes', async () => {
    await createPlan()
    renderToday()
    const start = await screen.findByRole('button', { name: 'Start workout' })
    const other = await createProgram('New plan')
    await addSessionTemplate(other, 'Leg day')
    await setProgramActive(other)
    await userEvent.click(start)
    expect(await screen.findByRole('heading', { name: 'Leg day' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toMatch(/no longer available/)
    expect(navigate).not.toHaveBeenCalled()
    expect(await db.workoutSessions.count()).toBe(0)
  })

  it('shows a create-program entry action on a fresh install', async () => {
    renderToday()

    const heading = await screen.findByRole('heading', {
      name: 'Create a program',
    })
    expect(heading).toBeTruthy()
    expect(
      screen.getByRole('button', { name: /create a program/i }),
    ).toBeTruthy()
    expect(
      screen.getByRole('button', { name: /start empty workout/i }),
    ).toBeTruthy()
  })

  it('routes the fresh-install action to the programs screen', async () => {
    renderToday()
    await screen.findByRole('heading', { name: 'Create a program' })

    await userEvent.click(
      screen.getByRole('button', { name: /create a program/i }),
    )

    expect(navigate).toHaveBeenCalledWith('/programs')
  })

  it('offers only one empty-workout action on a fresh install', async () => {
    renderToday()
    await screen.findByRole('heading', { name: 'Create a program' })

    expect(
      screen.getAllByRole('button', { name: /start empty workout/i }),
    ).toHaveLength(1)
  })

  it('puts the next workout above the Coach and note cards', async () => {
    const programId = await createProgram('Upper/Lower')
    await addSessionTemplate(programId, 'Upper A')
    await setProgramActive(programId)

    renderToday()
    await screen.findByRole('heading', { name: 'Upper A' })

    expect(cardOrder()[0]).toBe('primary')
    expect(cardOrder()).toContain('coach')
    expect(screen.queryByText(/AI briefing/i)).toBeNull()
  })

  it('puts an in-progress workout first and resumes it', async () => {
    const programId = await createProgram('Upper/Lower')
    const templateId = await addSessionTemplate(programId, 'Upper A')
    await setProgramActive(programId)
    const template = await db.sessionTemplates.get(templateId)
    const program = await db.programs.get(programId)
    await startSession(template!, { ...program!, isActive: true })

    renderToday()
    const resume = await screen.findByRole('button', { name: /resume/i })

    expect(cardOrder()[0]).toBe('primary')
    expect(screen.queryByRole('button', { name: 'Start workout' })).toBeNull()
    await userEvent.click(resume)
    expect(navigate).toHaveBeenCalledWith('/workout')
  })

  it('offers a retry instead of a permanent skeleton when the read fails', async () => {
    const original = db.workoutSessions.filter.bind(db.workoutSessions)
    let calls = 0
    const spy = vi
      .spyOn(db.workoutSessions, 'filter')
      .mockImplementation((...args: Parameters<typeof original>) => {
        calls += 1
        if (calls === 1) {
          return {
            toArray: () => Promise.reject(new Error('IndexedDB unavailable')),
          } as unknown as ReturnType<typeof original>
        }
        return original(...args)
      })

    renderToday()

    const retry = await screen.findByRole('button', { name: /try again/i })
    expect(
      screen.getByRole('alert').textContent,
    ).toContain('IndexedDB unavailable')

    spy.mockRestore()
    await userEvent.click(retry)
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: /try again/i }),
      ).toBeNull(),
    )
    expect(
      within(document.body).getByRole('heading', { name: 'Create a program' }),
    ).toBeTruthy()
  })
})
