/** @vitest-environment jsdom */
import 'fake-indexeddb/auto'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { db } from '../db/schema'
import { createProgram } from '../db/repositories/programs'
import {
  getLocalSyncState,
  recordSyncFailure,
  recordSyncSuccess,
} from '../db/repositories/syncState'
import {
  CoachReservationActiveError,
  SnapshotHistoryConflictError,
  unpairCloudDevice,
} from '../lib/cloud'
import { CloudSyncNotice } from './CloudSyncNotice'

function renderNotice() {
  render(<MemoryRouter><CloudSyncNotice /></MemoryRouter>)
}

function pairInAnotherTab() {
  localStorage.setItem('workout-tracker:cloudAuthPaired', '1')
  act(() => window.dispatchEvent(new Event('storage')))
}

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()))
  localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps local-only changes compact and opens pairing details on request', async () => {
  localStorage.setItem('workout-tracker:lastExportAt', '1')
  renderNotice()
  await act(() => createProgram('Upper'))
  const local = await screen.findByRole('button', { name: 'On this device only' })
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  await userEvent.click(local)
  expect(screen.getByRole('dialog').textContent).toContain('Pair this device')
  expect(screen.getByRole('link').getAttribute('href')).toBe('/settings')
  await userEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  pairInAnotherTab()
  expect(screen.queryByRole('button', { name: 'On this device only' })).toBeNull()
  expect(screen.queryByRole('status')).toBeNull()

  await act(() => recordSyncFailure('Network failed'))
  expect(screen.queryByRole('status')).toBeNull()
  await act(() => recordSyncFailure('Network failed'))
  expect((await screen.findByRole('status')).textContent).toContain('Repeated upload')
  const state = await getLocalSyncState()
  await act(() => recordSyncSuccess({
    capturedRevision: state.localRevision, fence: state, cloudUpdatedAt: Date.now(),
  }))
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null)))
  await act(() => unpairCloudDevice())
  expect(await getLocalSyncState()).toMatchObject({
    syncedRevision: 0, pendingSince: null,
  })
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByRole('button', { name: 'On this device only' })).toBeNull()
  await act(() => createProgram('Lower'))
  expect(await screen.findByRole('button', { name: 'On this device only' })).toBeTruthy()
})

it('waits through transient offline edits and surfaces a prolonged offline queue on time', async () => {
  const now = new Date('2026-11-30T20:00:00Z')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  await createProgram('Upper')
  renderNotice()
  await screen.findByRole('button', { name: 'On this device only' })

  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(now)
  pairInAnotherTab()
  expect(screen.queryByRole('status')).toBeNull()
  act(() => vi.advanceTimersByTime(900_000))
  expect(screen.getByRole('status').textContent).toContain('Reconnect')
})

it('explains how to recover when a newer cloud history blocks the first upload', async () => {
  const conflict = new SnapshotHistoryConflictError()
  pairInAnotherTab()
  await createProgram('Local plan')
  renderNotice()
  await act(() => recordSyncFailure(conflict.message))
  expect((await screen.findByRole('status')).textContent).toContain(conflict.message)
  expect(screen.getByRole('link', { name: 'Open Settings' }).getAttribute('href')).toBe('/settings')
})

it('keeps ambiguous legacy data quiet until an upload repeatedly fails', async () => {
  await createProgram('Upper')
  renderNotice()
  await screen.findByRole('button', { name: 'On this device only' })
  // A previous app build reset the watermark on sign-out and did not track
  // whether edits were pending at the time.
  await act(() => db.syncState.update('local', { authEpoch: 1, pendingSince: undefined }))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'On this device only' })).toBeNull())
  pairInAnotherTab()
  await act(() => recordSyncFailure('Server unavailable'))
  expect(screen.queryByRole('status')).toBeNull()
  await act(() => recordSyncFailure('Server unavailable'))
  expect((await screen.findByRole('status')).textContent).toContain('Repeated upload')
})

it('gives Coach reservations time to finish and rechecks a stalled queue on resume', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-30T20:00:00Z'))
  await createProgram('Upper')
  const reservation = new CoachReservationActiveError()
  await recordSyncFailure(reservation.message)
  await recordSyncFailure(reservation.message)
  renderNotice()
  await screen.findByRole('button', { name: 'On this device only' })
  pairInAnotherTab()
  expect(screen.queryByRole('status')).toBeNull()
  vi.setSystemTime(new Date('2026-11-30T20:20:00Z'))
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(screen.getByRole('status').textContent).toContain('longer than usual')
})
