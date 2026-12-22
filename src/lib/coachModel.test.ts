/** @vitest-environment jsdom */
import { createElement } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  COACH_MODEL,
  COACH_REASONING_EFFORT_LABELS,
  COACH_REQUEST_REASONING_EFFORT,
  isCoachReasoningEffort,
} from './chatTypes'
import { parseCoachStateForTest } from './chatApi'
import { CoachComposer } from '../components/CoachComposer'

describe('coach model and effort', () => {
  it('composes new messages at the product default', () => {
    expect(COACH_REQUEST_REASONING_EFFORT).toBe('xhigh')
    expect(COACH_MODEL).toBe('gpt-6.3-astra')
  })

  it('keeps historical efforts readable', () => {
    for (const effort of ['medium', 'high', 'xhigh'] as const) {
      expect(isCoachReasoningEffort(effort)).toBe(true)
      expect(COACH_REASONING_EFFORT_LABELS[effort]).toBeTruthy()
    }
    expect(isCoachReasoningEffort('ultra')).toBe(false)
    expect(isCoachReasoningEffort(null)).toBe(false)
  })

  it('parses a legacy transcript row without losing its effort', () => {
    const state = parseCoachStateForTest({
      messages: [
        {
          id: 'm1',
          sequence: 1,
          role: 'assistant',
          text: 'Older answer',
          createdAt: 1,
          reasoningEffort: 'xhigh',
          model: 'gpt-5.6-sol',
        },
        {
          id: 'm2',
          sequence: 2,
          role: 'assistant',
          text: 'New answer',
          createdAt: 2,
          reasoningEffort: 'high',
          model: 'gpt-6-astra',
        },
      ],
    })
    expect(state.messages.map((m) => m.reasoningEffort)).toEqual([
      'xhigh',
      'high',
    ])
    expect(state.messages.map((m) => m.model)).toEqual([
      'gpt-5.6-sol',
      'gpt-6-astra',
    ])
  })

  it('shows the selected model and sends extra high reasoning from the composer', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined)
    render(
      createElement(CoachComposer, {
        hasActiveWorkout: false,
        disabled: false,
        onSend,
        onDraftChange: vi.fn(),
      }),
    )
    expect(screen.getByText('Extra high reasoning')).toBeTruthy()
    expect(screen.getByText('gpt-6.3-astra')).toBeTruthy()
    const input = screen.getByRole('textbox', { name: 'Message Coach' })
    fireEvent.change(input, { target: { value: 'Plan a workout' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Plan a workout', 'xhigh'))
  })
})
