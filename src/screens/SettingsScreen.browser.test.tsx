/** @vitest-environment jsdom */
import 'fake-indexeddb/auto'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { db } from '../db/schema'
import { buildExportPayload } from '../db/repositories/exportImport'
import { startSession } from '../db/repositories/sessions'
import { hasPendingLocalChanges } from '../db/repositories/syncState'
import { useActiveWorkout } from '../store/activeWorkout'
import { useTimer } from '../store/timer'
import { SettingsScreen } from './SettingsScreen'

vi.mock('../components/ReleaseSection', () => ({ ReleaseSection: () => null }))

const updatedAt = Date.parse('2026-08-03T12:00:00Z')

async function stubCloud(initiallyPaired: boolean) {
  const cloudWorkoutId = await startSession(null, null)
  const payload = await buildExportPayload()
  await Promise.all(db.tables.map((table) => table.clear()))
  let paired = initiallyPaired
  const remote = { available: true }
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input)
    if (url === '/api/auth/cloud') {
      if (init?.method === 'POST') paired = true
      return Response.json({
        paired,
        device: paired ? {
          id: 'phone', name: 'Phone', createdAt: 1, lastSeenAt: 1, expiresAt: 2,
        } : null,
      })
    }
    if (url === '/api/cloud/snapshot' && (init?.method ?? 'GET') === 'GET') {
      if (!remote.available) return Response.json({ error: 'snapshot_not_found' }, { status: 404 })
      return Response.json({ snapshot: {
        id: 'primary', updatedAt, createdAt: updatedAt, sourceDevice: 'phone',
        schemaVersion: payload.schemaVersion, payload,
      } })
    }
    if (url === '/api/cloud/briefing/latest' || url === '/api/cloud/memory') {
      return Response.json({}, { status: 404 })
    }
    throw new Error(`Unexpected ${init?.method ?? 'GET'} request to ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { cloudWorkoutId, fetchMock, remote }
}

function renderSettings() {
  return render(<MemoryRouter><SettingsScreen /></MemoryRouter>)
}

describe('Settings cloud restore', () => {
  beforeEach(async () => {
    localStorage.clear()
    await Promise.all(db.tables.map((table) => table.clear()))
    useActiveWorkout.getState().setActiveSession(null)
    useTimer.getState().stop()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('pairs a fresh device and restores its cloud workout without uploading', async () => {
    const { cloudWorkoutId, fetchMock } = await stubCloud(false)
    const user = userEvent.setup()
    renderSettings()
    expect(screen.queryByRole('button', { name: 'Restore from cloud' })).toBeNull()
    await user.type(screen.getByLabelText('Cloud pairing code'), 'test-code')
    await user.click(screen.getByRole('button', { name: 'Pair device' }))
    await user.click(await screen.findByRole('button', { name: 'Restore from cloud' }))
    const dialog = await screen.findByRole('dialog', { name: 'Restore cloud snapshot?' })
    expect(within(dialog).getByText('Workouts').nextElementSibling?.textContent).toBe('1')
    expect(await db.workoutSessions.count()).toBe(0)
    await user.click(within(dialog).getByRole('button', { name: 'Restore snapshot' }))
    await screen.findByText('Cloud snapshot restored to this device.')
    expect(await db.workoutSessions.toCollection().primaryKeys()).toEqual([cloudWorkoutId])
    expect(await hasPendingLocalChanges()).toBe(false)
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false)
  })

  it('allows cancellation and requires confirmation to replace unsynced local data', async () => {
    const { cloudWorkoutId } = await stubCloud(true)
    const localWorkoutId = await startSession(null, null)
    useActiveWorkout.getState().setActiveSession(localWorkoutId)
    useTimer.setState({ exerciseId: 'local-exercise', expiresAt: updatedAt })
    const user = userEvent.setup()
    renderSettings()
    const restore = await screen.findByRole('button', { name: 'Restore from cloud' })
    await user.click(restore)
    let dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/local changes waiting to sync/)).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(await db.workoutSessions.toCollection().primaryKeys()).toEqual([localWorkoutId])
    expect(useActiveWorkout.getState().sessionId).toBe(localWorkoutId)
    expect(useTimer.getState().exerciseId).toBe('local-exercise')
    await user.click(restore)
    dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Replace local data' }))
    await screen.findByText('Cloud snapshot restored to this device.')
    expect(await db.workoutSessions.toCollection().primaryKeys()).toEqual([cloudWorkoutId])
    expect(useActiveWorkout.getState().sessionId).toBeNull()
    expect(useTimer.getState().expiresAt).toBeNull()
  })

  it('reports an unavailable snapshot, preserves local data, and permits a retry', async () => {
    const { remote } = await stubCloud(true)
    const localWorkoutId = await startSession(null, null)
    remote.available = false
    const user = userEvent.setup()
    renderSettings()
    const restore = await screen.findByRole('button', { name: 'Restore from cloud' })
    await user.click(restore)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/no cloud workout copy/i))
    expect(await db.workoutSessions.toCollection().primaryKeys()).toEqual([localWorkoutId])
    expect(screen.queryByRole('dialog')).toBeNull()
    remote.available = true
    await user.click(restore)
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the current workout when the reviewed snapshot disappears before confirmation', async () => {
    const { remote } = await stubCloud(true)
    const localWorkoutId = await startSession(null, null)
    useActiveWorkout.getState().setActiveSession(localWorkoutId)
    const user = userEvent.setup()
    renderSettings()
    await user.click(await screen.findByRole('button', { name: 'Restore from cloud' }))
    const dialog = await screen.findByRole('dialog')
    remote.available = false
    await user.click(within(dialog).getByRole('button', { name: 'Replace local data' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/cloud copy changed/i))
    expect(await db.workoutSessions.toCollection().primaryKeys()).toEqual([localWorkoutId])
    expect(useActiveWorkout.getState().sessionId).toBe(localWorkoutId)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
