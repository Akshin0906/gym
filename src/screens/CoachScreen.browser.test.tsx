/** @vitest-environment jsdom */
import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { db } from '../db/schema'
import * as chatApi from '../lib/chatApi'
import { buildLiveCoachContext } from '../lib/chatContext'
import type { CoachConversationState, CoachProposal } from '../lib/chatTypes'
import * as cloud from '../lib/cloud'
import { CoachScreen } from './CoachScreen'

const idleState: CoachConversationState = {
  conversation: null, bridge: null, counts: { queued: 0, processing: 0, proposed: 0 },
  pendingJobs: [], latestMessageSequence: 0, latestProposalUpdatedAt: 1,
}

beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto)
  HTMLElement.prototype.scrollIntoView = vi.fn()
  await Promise.all(db.tables.map((table) => table.clear()))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('shows a saved action’s sync failure and retries its receipt after reopening Coach', async () => {
  const { context, stateHash } = await buildLiveCoachContext()
  const proposal: CoachProposal = {
    id: 'p', messageId: 'm', jobId: 'j', status: 'proposed',
    createdAt: 1, updatedAt: 1, result: null,
    actionPlan: {
      title: 'Save note', summary: 'Record a training preference', scope: 'ai_memory',
      sourceStateHash: stateHash, sourceActionStateHash: context.actionStateHashes.ai_memory,
      actions: [{ type: 'save_ai_note', body: 'Prefer mornings' }],
    },
  }
  vi.spyOn(chatApi, 'fetchCoachState').mockResolvedValue(idleState)
  vi.spyOn(chatApi, 'fetchFullCoachTranscript').mockResolvedValue({
    messages: [], proposals: [proposal], nextCursor: 0, hasMore: false,
  })
  vi.spyOn(chatApi, 'reserveCoachProposal').mockResolvedValue({ ...proposal, reserved: true })
  const report = vi.spyOn(chatApi, 'reportCoachProposalResult').mockResolvedValue(null)
  vi.spyOn(cloud, 'assertCoachSnapshotBase').mockResolvedValue()
  const upload = vi.spyOn(cloud, 'uploadCloudSnapshot')
    .mockRejectedValueOnce(new Error('The connection was interrupted.'))
    .mockRejectedValueOnce(new cloud.SnapshotHistoryConflictError())
    .mockResolvedValue({ updatedAt: 123 })

  const view = render(<MemoryRouter><CoachScreen /></MemoryRouter>)
  fireEvent.click(await screen.findByRole('button', { name: 'Save to AI Memory' }))
  expect(await screen.findByText('The connection was interrupted.')).toBeTruthy()
  expect(await db.aiNotes.count()).toBe(1)
  view.unmount()

  render(<MemoryRouter><CoachScreen /></MemoryRouter>)
  const restoreLink = await screen.findByRole('link', { name: 'Restore from cloud' })
  expect(restoreLink.getAttribute('href')).toBe('/settings')
  fireEvent.click(screen.getByRole('button', { name: 'Retry sync' }))
  await waitFor(() => expect(report).toHaveBeenCalledWith('p', 'applied', expect.objectContaining({
    result: expect.objectContaining({ syncPending: false }),
  })))
  expect(screen.queryByRole('button', { name: 'Retry sync' })).toBeNull()
  expect(upload).toHaveBeenCalledTimes(3)
  expect(await db.aiNotes.count()).toBe(1)
})

const failedTurn = {
  sequence: 1, id: 'msg_failed', role: 'user', text: 'Help me plan my workout.',
  createdAt: 1, reasoningEffort: 'high', model: null, jobId: 'failed-job', jobStatus: 'failed',
} as const

it('reports a job that leaves the queue without a reply and resends it once', async () => {
  const queue = { id: 'failed-job', status: 'queued', createdAt: 1 } as const
  const state = vi.spyOn(chatApi, 'fetchCoachState').mockResolvedValue({
    ...idleState, latestMessageSequence: 1, pendingJobs: [queue],
  })
  const failedPage = { messages: [failedTurn], proposals: [], nextCursor: 1, hasMore: false }
  const transcript = vi.spyOn(chatApi, 'fetchFullCoachTranscript').mockResolvedValue({
    ...failedPage, messages: [{ ...failedTurn, jobStatus: 'queued' }],
  })
  const retryTurn = { ...failedTurn, id: 'msg_retry', sequence: 2, jobStatus: 'queued', reasoningEffort: 'xhigh' as const }
  const verifyTurn = vi.spyOn(chatApi, 'fetchCoachTranscriptPage').mockResolvedValue(failedPage)
  const post = vi.spyOn(chatApi, 'postCoachMessage').mockImplementation(async () => {
    transcript.mockResolvedValue({
      ...failedPage, messages: [failedTurn, retryTurn], nextCursor: 2,
    })
    state.mockResolvedValue({ ...idleState, latestMessageSequence: 2, pendingJobs: [{ ...queue, id: 'retry-job' }] })
    return { message: retryTurn, replayed: false }
  })

  render(<MemoryRouter><CoachScreen /></MemoryRouter>)
  expect(await screen.findByText('Waiting for your Mac…')).toBeTruthy()
  state.mockResolvedValue({ ...idleState, latestMessageSequence: 1 })
  transcript.mockResolvedValue(failedPage)
  fireEvent.focus(window)
  expect(await screen.findByText('Coach couldn’t finish this reply.')).toBeTruthy()
  const retry = screen.getByRole('button', { name: 'Send again' })
  fireEvent.click(retry)
  fireEvent.click(retry)
  await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({
    text: failedTurn.text, reasoningEffort: 'xhigh', clientMessageId: 'retry-msg_failed',
  })))
  expect(verifyTurn).toHaveBeenCalledTimes(1)
  expect(post).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull())
})

it('refreshes a stale failed message when another device has already continued the conversation', async () => {
  vi.spyOn(chatApi, 'fetchCoachState').mockResolvedValue({ ...idleState, latestMessageSequence: 1 })
  const failedPage = { messages: [failedTurn], proposals: [], nextCursor: 1, hasMore: false }
  const later = { ...failedTurn, id: 'later', sequence: 2, text: 'A different question', jobStatus: 'completed' }
  const continued = { ...failedPage, messages: [failedTurn, later], nextCursor: 2 }
  const transcript = vi.spyOn(chatApi, 'fetchFullCoachTranscript').mockResolvedValue(failedPage)
  vi.spyOn(chatApi, 'fetchCoachTranscriptPage').mockResolvedValue(continued)
  const post = vi.spyOn(chatApi, 'postCoachMessage')
  render(<MemoryRouter><CoachScreen /></MemoryRouter>)
  const retry = await screen.findByRole('button', { name: 'Send again' })
  transcript.mockResolvedValue(continued)
  fireEvent.click(retry)
  expect(await screen.findByText(later.text)).toBeTruthy()
  expect(post).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull()
})
