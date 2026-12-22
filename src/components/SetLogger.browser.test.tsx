/**
 * @vitest-environment jsdom
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { db } from '../db/schema'
import { buildExportPayload } from '../db/repositories/exportImport'
import { createCustomExercise } from '../db/repositories/exercises'
import { logSet, recordPreWorkoutCheckIn } from '../db/repositories/sessions'
import type { LoadConvention, LoggedSet } from '../db/types'
import { SetLogger } from './SetLogger'

const SESSION_ID = 'set-logger-session'

async function seed(convention?: LoadConvention) {
  const exerciseId = await createCustomExercise({
    name: 'Cable Lateral Raise',
    primaryMuscle: 'shoulders',
    secondaryMuscles: [],
    notes: '',
    defaultRestSeconds: 75,
    hiddenFromLibrary: false,
    ...(convention ? { measurement: { loadConvention: convention } } : {}),
  })
  await db.workoutSessions.add({
    id: SESSION_ID,
    sessionTemplateId: null,
    programId: null,
    name: 'Pull',
    programName: null,
    exerciseSnapshot: [
      {
        exerciseId,
        order: 0,
        targetSets: 3,
        targetRepRange: '12-15',
        loadConvention: convention ?? 'unknown',
      },
    ],
    startedAt: 1_000,
    completedAt: null,
    preWorkoutCheckIn: null,
  })
  await recordPreWorkoutCheckIn(SESSION_ID, 7)
  return exerciseId
}

async function currentSets(exerciseId: string): Promise<LoggedSet[]> {
  const rows = await db.loggedSets
    .where('workoutSessionId')
    .equals(SESSION_ID)
    .toArray()
  return rows
    .filter((row) => row.exerciseId === exerciseId)
    .sort((a, b) => a.setNumber - b.setNumber)
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()))
})

describe('SetLogger (browser)', () => {
  it.each(['Single-Arm Dumbbell Row', 'Concentration Curl'])(
    'labels grouped reps per arm for the stock %s using the frozen workout count',
    async (name) => {
      const exerciseId = await seed('per_dumbbell')
      const existingSet: LoggedSet = {
        id: 'earlier-set', exerciseId, workoutSessionId: SESSION_ID,
        setNumber: 1, weightLbs: 20, reps: 8, rpe: null, loggedAt: 1000,
        loadConvention: 'per_dumbbell', dumbbellCount: 1,
      }
      render(
        <SetLogger
          sessionId={SESSION_ID}
          exerciseId={exerciseId}
          exercise={{ name, isCustom: false, measurement: { loadConvention: 'per_dumbbell', dumbbellCount: 1 } }}
          snapshot={{ loadConvention: 'per_dumbbell', dumbbellCount: 2 }}
          existingSets={[existingSet]}
          previousSets={[]}
          defaultRestSeconds={75}
          onChange={vi.fn()}
        />,
      )
      expect(screen.getByLabelText('Reps per arm')).toBeTruthy()
      expect(screen.getByText(/enter the weight of one dumbbell.*log both arms as one set/i)).toBeTruthy()
      await userEvent.click(screen.getByRole('button', { name: 'Edit set' }))
      const olderSet = within(screen.getByRole('listitem'))
      expect(olderSet.getByLabelText('Reps')).toBeTruthy()
      expect(olderSet.getByText(/log a separate set for each arm/i)).toBeTruthy()
    },
  )

  it('reads the frozen plan when editing a historical row recorded without its own unit or count', async () => {
    const exerciseId = await seed('per_dumbbell')
    const planOnly: LoggedSet = {
      id: 'plan-only', workoutSessionId: SESSION_ID, exerciseId, setNumber: 1,
      weightLbs: 30, reps: 10, rpe: null, loggedAt: 1000,
    }
    render(
      <SetLogger
        sessionId={SESSION_ID}
        exerciseId={exerciseId}
        exercise={{ name: 'Concentration Curl', isCustom: false }}
        snapshot={{ loadConvention: 'per_dumbbell', dumbbellCount: 2 }}
        existingSets={[planOnly]}
        previousSets={[]}
        defaultRestSeconds={75}
        onChange={vi.fn()}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Edit set' }))
    const editor = within(screen.getByRole('listitem'))
    expect(editor.getByLabelText('Reps per arm')).toBeTruthy()
    expect(editor.getByLabelText('Weight per dumbbell in pounds')).toBeTruthy()
  })

  it('saves and exports a zero assistance load for an edited plan-only row', async () => {
    const exerciseId = await seed('assistance')
    const planOnly: LoggedSet = {
      id: 'plan-only', workoutSessionId: SESSION_ID, exerciseId, setNumber: 1,
      weightLbs: 30, reps: 10, rpe: null, loggedAt: Date.now(),
    }
    await db.loggedSets.add(planOnly)
    render(
      <SetLogger
        sessionId={SESSION_ID}
        exerciseId={exerciseId}
        snapshot={{ loadConvention: 'assistance' }}
        existingSets={[planOnly]}
        previousSets={[]}
        defaultRestSeconds={75}
        onChange={vi.fn()}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Edit set' }))
    const editor = within(screen.getByRole('listitem'))
    const weight = editor.getByLabelText('Assistance weight in pounds')
    await userEvent.clear(weight)
    await userEvent.type(weight, '0')
    await userEvent.click(editor.getByRole('button', { name: 'Save' }))
    await waitFor(async () => {
      const exported = (await buildExportPayload()).data.loggedSets[0]
      expect(exported).toMatchObject({ id: planOnly.id, weightLbs: 0, loadConvention: 'assistance' })
    })
  })

  it.each([
    { name: 'Dumbbell Bench Press', isCustom: false },
    { name: 'Concentration Curl', isCustom: true },
  ])('keeps the ordinary reps label for $name (custom: $isCustom)', async (exercise) => {
    const exerciseId = await seed('per_dumbbell')
    render(
      <SetLogger
        sessionId={SESSION_ID}
        exerciseId={exerciseId}
        exercise={exercise}
        snapshot={{ loadConvention: 'per_dumbbell', dumbbellCount: 2 }}
        existingSets={[]}
        previousSets={[]}
        defaultRestSeconds={75}
        onChange={vi.fn()}
      />,
    )
    expect(screen.getByLabelText('Reps')).toBeTruthy()
    expect(screen.queryByLabelText('Reps per arm')).toBeNull()
    expect(screen.getByText(/log the pair as one set/i)).toBeTruthy()
  })

  it('edits a set without changing its classification', async () => {
    const exerciseId = await seed()
    const logged = await logSet({
      sessionId: SESSION_ID,
      exerciseId,
      weightLbs: 20,
      reps: 12,
      rpe: 8,
    })
    const onChange = vi.fn()

    render(
      <SetLogger
        sessionId={SESSION_ID}
        exerciseId={exerciseId}
        existingSets={await currentSets(exerciseId)}
        previousSets={[]}
        defaultRestSeconds={75}
        onChange={onChange}
      />,
    )

    await userEvent.click(screen.getByRole('button', { name: /edit set/i }))
    expect(screen.queryByRole('checkbox', { name: /warm-up/i })).toBeNull()
    expect(screen.queryByText(/RPE is optional and per set/i)).toBeNull()
    const editForm = within(screen.getByRole('listitem'))
    await userEvent.clear(editForm.getByLabelText(/^reps$/i))
    await userEvent.type(editForm.getByLabelText(/^reps$/i), '13')
    await userEvent.clear(editForm.getByLabelText(/^rpe$/i))
    await userEvent.type(editForm.getByLabelText(/^rpe$/i), '9')
    await userEvent.click(screen.getByRole('button', { name: /save/i }))

    await waitFor(async () => {
      const saved = await db.loggedSets.get(logged.id)
      expect(saved).toMatchObject({ reps: 13, rpe: 9 })
      expect(saved?.setKind).toBeUndefined()
    })
    expect(onChange).toHaveBeenCalled()
  })

  it('preserves a previously logged warm-up when editing its reps', async () => {
    const exerciseId = await seed()
    const logged = await logSet({
      sessionId: SESSION_ID,
      exerciseId,
      weightLbs: 20,
      reps: 12,
      rpe: 8,
      setKind: 'warmup',
    })

    render(
      <SetLogger
        sessionId={SESSION_ID}
        exerciseId={exerciseId}
        existingSets={await currentSets(exerciseId)}
        previousSets={[]}
        defaultRestSeconds={75}
        onChange={vi.fn()}
      />,
    )

    expect(screen.getByText('Warm-up')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: /edit set/i }))
    const editForm = within(screen.getByRole('listitem'))
    await userEvent.clear(editForm.getByLabelText(/^reps$/i))
    await userEvent.type(editForm.getByLabelText(/^reps$/i), '13')
    await userEvent.click(screen.getByRole('button', { name: /save/i }))

    await waitFor(async () => {
      expect(await db.loggedSets.get(logged.id)).toMatchObject({
        reps: 13,
        setKind: 'warmup',
      })
    })
  })

  it('can delete a set from the editor and undo it without losing its data', async () => {
    const exerciseId = await seed('total')
    await logSet({
      sessionId: SESSION_ID,
      exerciseId,
      weightLbs: 50,
      reps: 10,
      rpe: 8,
    })
    const sets = await currentSets(exerciseId)
    const onChange = vi.fn()
    const row = (existingSets: LoggedSet[]) => (
      <SetLogger
        sessionId={SESSION_ID}
        exerciseId={exerciseId}
        existingSets={existingSets}
        previousSets={[]}
        snapshot={{ loadConvention: 'total' }}
        defaultRestSeconds={75}
        onChange={onChange}
      />
    )
    const { rerender } = render(row(sets))
    await userEvent.click(screen.getByRole('button', { name: 'Edit set' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete set' }))
    await screen.findByText('Set deleted')
    const after = await currentSets(exerciseId)
    expect(after).toEqual([])
    rerender(row(after))
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2))
    expect(await currentSets(exerciseId)).toEqual(sets)
  })

  it('logs a regular set with optional RPE and no warm-up control', async () => {
    const exerciseId = await seed()
    const onStartRest = vi.fn()

    render(
      <SetLogger
        sessionId={SESSION_ID}
        exerciseId={exerciseId}
        existingSets={[]}
        previousSets={[]}
        defaultRestSeconds={75}
        onStartRest={onStartRest}
        onChange={vi.fn()}
      />,
    )

    expect(screen.queryByRole('checkbox', { name: /warm-up/i })).toBeNull()
    expect(screen.queryByText(/RPE is optional and per set/i)).toBeNull()
    expect(screen.getByLabelText(/^rpe$/i)).toBeTruthy()
    await userEvent.type(screen.getByLabelText(/weight in pounds/i), '20')
    await userEvent.type(screen.getByLabelText(/^reps$/i), '12')
    await userEvent.click(screen.getByRole('button', { name: /log set/i }))

    await waitFor(async () => {
      const sets = await currentSets(exerciseId)
      expect(sets).toHaveLength(1)
      expect(sets[0]).toMatchObject({ weightLbs: 20, reps: 12, rpe: null })
      expect(sets[0].setKind ?? 'working').toBe('working')
    })
    expect(onStartRest).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Start 75s rest' }))
    expect(onStartRest).toHaveBeenCalledWith(75, 1)
  })

  it('labels the load field for the session’s measurement', async () => {
    const exerciseId = await seed('assistance')

    render(
      <SetLogger
        sessionId={SESSION_ID}
        exerciseId={exerciseId}
        existingSets={[]}
        previousSets={[]}
        defaultRestSeconds={75}
        snapshot={{ loadConvention: 'assistance' }}
        onChange={vi.fn()}
      />,
    )

    expect(screen.getByLabelText(/assistance weight in pounds/i)).toBeTruthy()
    // Zero is a real value here, so the input must allow it.
    expect(
      screen.getByLabelText(/assistance weight in pounds/i).getAttribute('min'),
    ).toBe('0')
  })

  it('labels the edit field for the row’s own measurement and saves a zero', async () => {
    // The edit form hardcoded "Weight in pounds" regardless of what the row
    // actually recorded, so an assistance set was labelled as total load and
    // its input refused the zero that is legitimate for it.
    const exerciseId = await seed('assistance')
    const logged = await logSet({
      sessionId: SESSION_ID,
      exerciseId,
      weightLbs: 40,
      reps: 8,
      rpe: null,
    })

    render(
      <SetLogger
        sessionId={SESSION_ID}
        exerciseId={exerciseId}
        existingSets={await currentSets(exerciseId)}
        previousSets={[]}
        defaultRestSeconds={75}
        snapshot={{ loadConvention: 'assistance' }}
        onChange={vi.fn()}
      />,
    )

    await userEvent.click(screen.getByRole('button', { name: /edit set/i }))
    // Scoped to the edit row: the new-set form below has its own weight field.
    const editRow = within(screen.getByRole('listitem'))
    const field = editRow.getByLabelText(/assistance weight in pounds/i)
    expect(field.getAttribute('min')).toBe('0')
    expect(editRow.queryByLabelText(/^weight in pounds$/i)).toBeNull()

    await userEvent.clear(field)
    await userEvent.type(field, '0')
    await userEvent.click(screen.getByRole('button', { name: /save/i }))

    await waitFor(async () => {
      expect((await db.loggedSets.get(logged.id))?.weightLbs).toBe(0)
    })
  })

  it('keeps an explicitly recorded unknown unit when the session plan has a different unit', async () => {
    const exerciseId = await seed('machine_setting')
    await db.loggedSets.add({
      id: 'legacy',
      loadConvention: 'unknown',
      workoutSessionId: SESSION_ID,
      exerciseId,
      setNumber: 1,
      weightLbs: 100,
      reps: 8,
      rpe: null,
      loggedAt: 1_500,
    })

    render(
      <SetLogger
        sessionId={SESSION_ID}
        exerciseId={exerciseId}
        existingSets={await currentSets(exerciseId)}
        previousSets={[]}
        defaultRestSeconds={75}
        snapshot={{ loadConvention: 'machine_setting' }}
        onChange={vi.fn()}
      />,
    )

    await userEvent.click(screen.getByRole('button', { name: /edit set/i }))
    // The row froze nothing, so it reads as plain pounds and refuses 0, even
    // though the surrounding session plan is a machine setting.
    const editRow = within(screen.getByRole('listitem'))
    const field = editRow.getByLabelText(/^weight in pounds$/i)
    expect(field.getAttribute('min')).toBeNull()
    expect(editRow.queryByLabelText(/machine setting/i)).toBeNull()
  })

  it('does not prefill from a prior session with an incompatible measurement', async () => {
    const exerciseId = await seed('total')
    const previous: LoggedSet[] = [
      {
        id: 'prev',
        workoutSessionId: 'older-session',
        exerciseId,
        setNumber: 1,
        weightLbs: 60,
        reps: 8,
        rpe: null,
        loggedAt: 1,
        loadConvention: 'assistance',
      },
    ]

    render(
      <SetLogger
        sessionId={SESSION_ID}
        exerciseId={exerciseId}
        existingSets={[]}
        previousSets={previous}
        defaultRestSeconds={75}
        snapshot={{ loadConvention: 'total' }}
        onChange={vi.fn()}
      />,
    )

    // Carrying 60 lb of assistance into a total-load field would be wrong.
    expect(
      (screen.getByLabelText(/weight in pounds/i) as HTMLInputElement).value,
    ).toBe('')
    expect(screen.getByText(/different measurement/i)).toBeTruthy()
    expect(screen.getByText(/shown for reference only/i)).toBeTruthy()
    // The hint itself is labelled with its units.
    expect(screen.getByText(/lb assist/i)).toBeTruthy()
  })

  it('aligns comparable sets by row and keeps additional prior sets visible', async () => {
    const exerciseId = await seed('total')
    const existing: LoggedSet = {
      id: 'now',
      workoutSessionId: SESSION_ID,
      exerciseId,
      setNumber: 1,
      weightLbs: 100,
      reps: 6,
      rpe: 9,
      loggedAt: 1000,
      loadConvention: 'total',
    }
    const previous = [8, 7, 6].map((reps, index) => ({
      ...existing,
      id: `previous-${index}`,
      workoutSessionId: 'prior',
      setNumber: index + 1,
      weightLbs: 95,
      reps,
    }))
    render(
      <SetLogger
        sessionId={SESSION_ID}
        exerciseId={exerciseId}
        existingSets={[existing]}
        previousSets={previous}
        defaultRestSeconds={75}
        snapshot={{ loadConvention: 'total' }}
        onChange={vi.fn()}
      />,
    )
    const logged = within(screen.getByRole('listitem'))
    expect(logged.getByText('95 lb × 8 @9')).toBeTruthy()
    expect(screen.getByText('95 lb × 7 @9').closest('form')).toBeTruthy()
    expect(screen.getByText('More from last session')).toBeTruthy()
    expect(screen.getByText('95 lb × 6 @9')).toBeTruthy()
    await userEvent.click(logged.getByRole('button', { name: 'Edit set' }))
    expect(screen.getByText('95 lb × 8 @9')).toBeTruthy()
  })

  it('still prefills from a comparable prior session', async () => {
    const exerciseId = await seed('total')
    const previous: LoggedSet[] = [
      {
        id: 'prev',
        workoutSessionId: 'older-session',
        exerciseId,
        setNumber: 1,
        weightLbs: 95,
        reps: 8,
        rpe: null,
        loggedAt: 1,
        loadConvention: 'total',
      },
    ]

    render(
      <SetLogger
        sessionId={SESSION_ID}
        exerciseId={exerciseId}
        existingSets={[]}
        previousSets={previous}
        defaultRestSeconds={75}
        snapshot={{ loadConvention: 'total' }}
        onChange={vi.fn()}
      />,
    )

    expect(
      (screen.getByLabelText(/weight in pounds/i) as HTMLInputElement).value,
    ).toBe('95')
    expect(screen.queryByText(/different measurement/i)).toBeNull()
  })

  it('seeds a new working set from the last WORKING set, not a warm-up', async () => {
    // The reported fixture: a 40x11 working set followed by a 100x1 single
    // explicitly marked as a warm-up. Seeding from whatever was logged last
    // typed the warm-up single into the next working-set row.
    const exerciseId = await seed('total')
    const previous: LoggedSet[] = [
      {
        id: 'prev-working',
        workoutSessionId: 'older-session',
        exerciseId,
        setNumber: 1,
        weightLbs: 40,
        reps: 11,
        rpe: null,
        loggedAt: 1,
        loadConvention: 'total',
        setKind: 'working',
      },
      {
        id: 'prev-warmup',
        workoutSessionId: 'older-session',
        exerciseId,
        setNumber: 2,
        weightLbs: 100,
        reps: 1,
        rpe: null,
        loggedAt: 2,
        loadConvention: 'total',
        setKind: 'warmup',
      },
    ]

    render(
      <SetLogger
        sessionId={SESSION_ID}
        exerciseId={exerciseId}
        existingSets={[]}
        previousSets={previous}
        defaultRestSeconds={75}
        snapshot={{ loadConvention: 'total' }}
        onChange={vi.fn()}
      />,
    )

    expect(
      (screen.getByLabelText(/weight in pounds/i) as HTMLInputElement).value,
    ).toBe('40')
    expect((screen.getByLabelText('Reps') as HTMLInputElement).value).toBe('11')
    // And the strip says which of the two was a warm-up.
    expect(screen.getAllByText(/warm-up$/i).length).toBeGreaterThan(0)
  })

  it('does not prefill an unrecorded legacy load into a recorded exercise', async () => {
    // Reading a legacy row as total pounds is the right DISPLAY default. It is
    // not a good enough reason to type that number into today's set.
    const exerciseId = await seed('total')
    const previous: LoggedSet[] = [
      {
        id: 'legacy',
        workoutSessionId: 'older-session',
        exerciseId,
        setNumber: 1,
        weightLbs: 95,
        reps: 8,
        rpe: null,
        loggedAt: 1,
      },
    ]

    render(
      <SetLogger
        sessionId={SESSION_ID}
        exerciseId={exerciseId}
        existingSets={[]}
        previousSets={previous}
        defaultRestSeconds={75}
        snapshot={{ loadConvention: 'total' }}
        onChange={vi.fn()}
      />,
    )

    expect(
      (screen.getByLabelText(/weight in pounds/i) as HTMLInputElement).value,
    ).toBe('')
    // Still shown, still explained.
    expect(screen.getByText(/different measurement/i)).toBeTruthy()
  })
})
