import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SessionFeedback } from './SessionFeedback'

describe('SessionFeedback', () => {
  it('renders three short, initially unanswered post-workout questions', () => {
    const html = renderToStaticMarkup(
      createElement(SessionFeedback, {
        onSave: async () => undefined,
        onSkip: () => undefined,
      }),
    )

    expect(html).toContain('Performance vs. what you expected')
    expect(html).toContain('Overall effort')
    expect(html).toContain('whole session, 0–10')
    expect(html).toContain('Pain or a physical problem?')
    expect(html).toContain('aria-label="0 of 10 — Rest"')
    expect(html).toContain('aria-label="10 of 10 — Maximal"')
    expect(html).toContain('aria-label="3 of 5 — As expected"')
    expect(html).toContain('Save and see summary')
    expect(html).toContain('Skip to summary')
    expect(html).toContain('disabled=""')
    expect(html).not.toContain('checked=""')
    // The pain follow-ups only appear after "Yes".
    expect(html).not.toContain('Stopped an exercise or the workout')
    expect(html).not.toContain('Don’t count normal effort or muscle burn.')
  })

  it('prefills a saved check-in, including the pain follow-up', () => {
    const html = renderToStaticMarkup(
      createElement(SessionFeedback, {
        initialAnswers: {
          version: 2,
          performance: 4,
          sessionRpe: 7,
          painImpact: 'modified',
        },
        onSave: async () => undefined,
        onSkip: () => undefined,
      }),
    )

    expect(html).toContain('Reduced or modified it')
    expect(html).toContain('Don’t count normal effort or muscle burn.')
    expect(html).toContain('Very hard')
    expect(html.match(/checked=""/g)).toHaveLength(4)
    expect(html).not.toContain('disabled=""')
  })

  it('does not retain the ambiguous legacy question wording', () => {
    const html = renderToStaticMarkup(
      createElement(SessionFeedback, {
        onSave: async () => undefined,
        onSkip: () => undefined,
      }),
    )

    expect(html).not.toContain('Did the session go as planned?')
    expect(html).not.toContain('How did that feel?')
  })
})
