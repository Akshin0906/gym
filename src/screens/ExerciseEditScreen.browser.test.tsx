/** @vitest-environment jsdom */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router'
import { db } from '../db/schema'
import { createCustomExercise } from '../db/repositories/exercises'
import type { ExerciseMeasurement } from '../db/types'
import { ExerciseEditScreen } from './ExerciseEditScreen'

async function renderEditor(measurement?: ExerciseMeasurement) {
  const id = await createCustomExercise({
    name: 'Curl',
    primaryMuscle: 'biceps',
    secondaryMuscles: [],
    notes: '',
    defaultRestSeconds: 75,
    hiddenFromLibrary: false,
    ...(measurement ? { measurement } : {}),
  })
  render(
    <MemoryRouter initialEntries={[`/library/${id}`]}>
      <Routes>
        <Route path="/library/:id" element={<ExerciseEditScreen />} />
        <Route path="/library" element={<p>Library</p>} />
      </Routes>
    </MemoryRouter>,
  )
  await screen.findByDisplayValue('Curl')
  return id
}

function unitSelect() {
  return screen.getByRole('combobox', { name: /What the weight number means/ })
}

function countButton(count: 1 | 2) {
  return screen.getByRole('button', { name: String(count) })
}

describe('dumbbell count in the exercise editor', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((table) => table.clear()))
  })

  it('starts at 2 when switched to per dumbbell, saves the choice, and drops it for another unit', async () => {
    const user = userEvent.setup()
    const id = await renderEditor()
    expect(screen.queryByLabelText(/default rest/i)).toBeNull()
    expect(screen.queryByRole('group', { name: 'Dumbbells per set' })).toBeNull()

    await user.selectOptions(unitSelect(), 'per_dumbbell')
    expect(screen.getByRole('group', {
      name: 'Dumbbells per set',
      description: /enter the weight of one dumbbell.*choose 2.*one entry covering both arms with reps per arm.*choose 1.*separate entry for each arm/i,
    })).toBeTruthy()
    expect(countButton(2).getAttribute('aria-pressed')).toBe('true')
    expect(countButton(1).getAttribute('aria-pressed')).toBe('false')

    await user.click(countButton(1))
    expect(countButton(1).getAttribute('aria-pressed')).toBe('true')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('Library')
    expect((await db.exercises.get(id))?.measurement).toEqual({
      loadConvention: 'per_dumbbell',
      dumbbellCount: 1,
    })
  })

  it('drops the count when the unit changes away from per dumbbell', async () => {
    const user = userEvent.setup()
    const id = await renderEditor({ loadConvention: 'per_dumbbell', dumbbellCount: 2 })
    await waitFor(() => expect(countButton(2).getAttribute('aria-pressed')).toBe('true'))
    await user.selectOptions(unitSelect(), 'total')
    expect(screen.queryByRole('group', { name: 'Dumbbells per set' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('Library')
    expect((await db.exercises.get(id))?.measurement).toEqual({ loadConvention: 'total' })
  })

  it('shows no count selected for a per-dumbbell exercise saved before counts existed', async () => {
    const user = userEvent.setup()
    const id = await renderEditor({ loadConvention: 'per_dumbbell' })
    await waitFor(() => expect(screen.getByRole('group', { name: 'Dumbbells per set' })).toBeTruthy())
    expect(countButton(1).getAttribute('aria-pressed')).toBe('false')
    expect(countButton(2).getAttribute('aria-pressed')).toBe('false')
    // Saving an unrelated edit does not invent a count.
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('Library')
    expect((await db.exercises.get(id))?.measurement).toEqual({
      loadConvention: 'per_dumbbell',
    })
  })
})
