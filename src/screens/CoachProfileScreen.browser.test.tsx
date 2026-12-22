/** @vitest-environment jsdom */
import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { db } from '../db/schema'
import { buildLiveCoachContext } from '../lib/chatContext'
import { CoachProfileScreen } from './CoachProfileScreen'

beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto)
  await Promise.all(db.tables.map(table => table.clear()))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mountProfile() {
  const router = createMemoryRouter([{ path: '/', element: <CoachProfileScreen /> }])
  render(<RouterProvider router={router} />)
}

async function click(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

it('edits legacy details alongside goals and pauses sharing without resetting archived periods', async () => {
  await db.aiMemorySettings.add({
    id: 'default', currentContext: 'Use a garage gym', athleteProfile: { goals: 'Strength' },
    paused: false, windowStartedAt: 1, fourMonthStartedAt: 2, createdAt: 1, updatedAt: 2,
  })
  await db.aiNotes.add({ id: 'a', body: 'Before lunch', createdAt: 1, updatedAt: 1 })
  mountProfile()
  await screen.findByText('Use a garage gym')
  await click('Edit athlete profile')
  fireEvent.change(screen.getByLabelText('Training goals'), { target: { value: 'Power' } })
  fireEvent.change(screen.getByLabelText('Other details'), { target: { value: 'Outdoor gym' } })
  await click('Save profile')
  await screen.findByText('Outdoor gym')
  expect((await buildLiveCoachContext()).context.athleteProfile).toMatchObject({
    goals: 'Power', additionalDetails: 'Outdoor gym',
  })
  const toggle = screen.getByRole('switch', { name: 'Use profile and notes' })
  fireEvent.click(toggle)
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'))
  expect(screen.queryByRole('button', { name: 'Add note' })).toBeNull()
  expect((await buildLiveCoachContext()).context).toMatchObject({
    athleteProfile: null, memory: { paused: true, recentNotes: [] },
  })
  fireEvent.click(toggle)
  await screen.findByRole('button', { name: 'Add note' })
  expect(await db.aiMemorySettings.get('default')).toMatchObject({
    currentContext: 'Outdoor gym', paused: false, windowStartedAt: 1, fourMonthStartedAt: 2,
  })
  expect((await buildLiveCoachContext()).context.memory.recentNotes[0].body).toBe('Before lunch')
})

it('adds, edits, deletes and restores a note without losing its identity', async () => {
  mountProfile()
  await click('Add note')
  fireEvent.change(screen.getByLabelText('Coach note'), { target: { value: 'Early sessions' } })
  await click('Save note')
  await screen.findByText('Early sessions')
  await click('Edit note')
  fireEvent.change(screen.getByLabelText('Coach note'), { target: { value: 'Evenings' } })
  await click('Save note')
  await screen.findByText('Evenings')
  const saved = await db.aiNotes.toArray()
  expect(saved).toHaveLength(1)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  await click('Delete note')
  await screen.findByRole('button', { name: 'Undo' })
  expect(await db.aiNotes.count()).toBe(0)
  await click('Undo')
  await screen.findByText('Evenings')
  expect(await db.aiNotes.toArray()).toEqual(saved)
})
