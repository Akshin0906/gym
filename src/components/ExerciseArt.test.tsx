import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SEED_EXERCISES } from '../db/seed'
import { ExerciseArt } from './ExerciseArt'
import { Muscle } from './TrainingArt'

const additionalMovements = [
  'Back Extension',
  'Cable Hammer Curl',
  'Cable Rear Delt Fly',
  'Dumbbell Lunge',
  'Dumbbell RDL',
  'Hip Abduction',
  'Hip Adduction',
  'Incline Dumbbell Hammer Curl',
  'Leg Press (Machine)',
  'Machine Hip Thrust',
  'Machine Leg Press',
  'Machine pulldown',
  'Seated Dumbbell Lateral Raise',
  'Single arm chest support row',
]

function picture(name: string) {
  const html = renderToStaticMarkup(<ExerciseArt name={name} />)
  return html.match(/<img [^>]*src="([^"]+)"/)?.[1]
}

describe('exercise illustrations', () => {
  it('gives each catalog movement a distinct picture, including grip and equipment variants', () => {
    const names = new Set([...SEED_EXERCISES.map(ex => ex.name), ...additionalMovements])
    const seen = new Map<string, string>()
    for (const name of names) {
      const src = picture(name)
      expect(src, name).toBeTruthy()
      if (!src) continue
      expect(seen.get(src), name).toBeUndefined()
      seen.set(src, name)
    }
  })

  it('tolerates differences in capitalization, spacing and punctuation', () => {
    expect(picture('  SINGLE-ARM  chest support ROW ')).toBe(picture('Single arm chest support row'))
    expect(picture('Front raise - dumbbell')).toBe(picture('Front Raise (Dumbbell)'))
  })

  it('keeps the muscle illustration for an unknown custom exercise', () => {
    expect(renderToStaticMarkup(<ExerciseArt name="My custom lift" muscle="quads" />)).toBe(
      renderToStaticMarkup(<Muscle type="Legs" size={44} />),
    )
  })
})
