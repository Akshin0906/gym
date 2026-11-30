import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../schema'
import { loadWorkoutSummary } from './workoutSummary'

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()))
  for (const [id, primaryMuscle] of [['bench', 'chest'], ['row', 'back']] as const) {
    await db.exercises.add({
      id, name: id, primaryMuscle, secondaryMuscles: [], notes: '',
      defaultRestSeconds: 90, isCustom: true, hiddenFromLibrary: false, createdAt: 0,
    })
  }
})

async function record(
  id: string,
  templateId: string,
  date: string,
  lifts: [exerciseId: string, weightLbs: number][],
  finished = true,
) {
  const startedAt = new Date(`${date}T10:00:00`).getTime()
  await db.workoutSessions.add({
    id, sessionTemplateId: templateId, programId: null, name: id, programName: null,
    exerciseSnapshot: [], startedAt,
    completedAt: finished ? new Date(`${date}T10:30:00`).getTime() : null,
  })
  for (const [exerciseId, weightLbs] of lifts) {
    await db.loggedSets.add({
      id: `${id}-${exerciseId}`, workoutSessionId: id, exerciseId,
      setNumber: 1, weightLbs, reps: 10, rpe: null, loggedAt: startedAt,
      setKind: 'working', loadConvention: 'total',
    })
  }
}

describe('loadWorkoutSummary historical comparisons', () => {
  it('uses the full prior template for totals and the last earlier occurrence for the exercise', async () => {
    // Previous week. Fetching only today's exercises would miss the row.
    await record('previous-template', 'upper', '2026-11-28', [['bench', 90], ['row', 40]])
    await record('recent-other-template', 'full', '2026-11-30', [['bench', 110]])
    await record('unfinished', 'upper', '2026-11-30', [['bench', 260]], false)
    await record('subject', 'upper', '2026-12-01', [['bench', 120]])
    await record('same-time', 'upper', '2026-12-01', [['bench', 300]])
    await record('future', 'upper', '2026-12-02', [['bench', 350]])

    const result = await loadWorkoutSummary('subject')

    expect(result.comparison).toMatchObject({
      sessionId: 'previous-template', workingSetDelta: -1, volumeDelta: -100,
    })
    expect(result.exercises[0].last).toMatchObject({
      kind: 'compared', trend: 'up', top: { weightLbs: 110 },
    })
    expect(result.bests).toMatchObject([{ kind: 'heaviest', previous: 110 }])
    expect(result.weekly).toEqual([{ muscle: 'chest', today: 1, week: 2 }])
  })

  it('keeps the last exercise, template and full set list consistent when earlier sessions tie', async () => {
    await record('z-prior', 'upper', '2026-11-28', [['bench', 95]])
    await record('a-prior', 'upper', '2026-11-28', [['bench', 90], ['row', 40]])
    await record('subject', 'upper', '2026-12-01', [['bench', 120]])

    const result = await loadWorkoutSummary('subject')

    expect(result.comparison).toMatchObject({
      sessionId: 'a-prior', workingSetDelta: -1, volumeDelta: -100,
    })
    expect(result.exercises[0].last).toMatchObject({ kind: 'compared', top: { weightLbs: 90 } })
    expect(result.bests).toMatchObject([{ kind: 'heaviest', previous: 95 }])
  })

  it('reports first time when the only other completions are simultaneous or later', async () => {
    await record('subject', 'upper', '2026-12-01', [['bench', 120]])
    await record('same-time', 'upper', '2026-12-01', [['bench', 100]])
    await record('future', 'upper', '2026-12-02', [['bench', 110]])

    const result = await loadWorkoutSummary('subject')

    expect(result.comparison).toBeNull()
    expect(result.exercises[0].last).toEqual({ kind: 'first_time' })
    expect(result.bests).toEqual([])
    expect(result.weekly).toEqual([{ muscle: 'chest', today: 1, week: 1 }])
  })
})
