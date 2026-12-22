/** @vitest-environment jsdom */
import 'fake-indexeddb/auto'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { db } from '../db/schema'
import { RecommendationBanner } from './RecommendationBanner'

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('refreshes an older cached card from a training-only briefing', async () => {
  await db.workoutSessions.add({
    id: 'session',
    sessionTemplateId: null,
    programId: null,
    name: 'Upper',
    programName: null,
    exerciseSnapshot: [],
    startedAt: 1,
    completedAt: 2,
  })
  const briefing = {
    briefingDate: '2026-12-14',
    createdAt: Date.parse('2026-12-14T19:00:00Z'),
    source: 'codex-local',
    snapshotUpdatedAt: Date.parse('2026-12-14T18:00:00Z'),
    headline: 'Upper body today',
    mode: 'normal' as const,
    sections: {
      todaysCall: 'Follow your planned session.',
      why: [],
      trainingTrend: 'Steady reps on the last two sessions.',
      watchOuts: [],
    },
    model: 'test',
    inputSummary: { latestCompletedWorkoutAt: 2 },
  }
  const old = {
    ...briefing,
    briefingDate: '2026-12-01',
    headline: 'Older briefing',
    sections: {
      ...briefing.sections,
      ouraRecovery: 'Old sleep data',
      recoveryStatus: 'fresh',
    },
  }
  await db.dailyBriefings.put(old)
  localStorage.setItem('workout-tracker:cloudAuthPaired', '1')
  let send!: (response: Response) => void
  const response = new Promise<Response>((resolve) => { send = resolve })
  const request = vi.fn(() => response)
  vi.stubGlobal('fetch', request)
  const user = userEvent.setup()
  render(<RecommendationBanner />)
  await user.click(await screen.findByRole('button', { name: /Older briefing/ }))
  expect(screen.queryByText(/Oura|Old sleep data/i)).toBeNull()
  send(Response.json({ briefing }))
  await screen.findByText(briefing.headline)
  expect(request).toHaveBeenCalledWith('/api/cloud/briefing/latest', { credentials: 'include' })
  expect(screen.getByText(briefing.sections.trainingTrend)).toBeTruthy()
  expect(screen.queryByText(/Older briefing|Oura|Recovery/i)).toBeNull()
  expect(await db.dailyBriefings.get(briefing.briefingDate)).toEqual(briefing)
})
