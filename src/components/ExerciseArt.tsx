import { normalizedExerciseName } from '../lib/exerciseName'
import { Illustration, Muscle, sessionMuscle } from './TrainingArt'

// Exercise screens share this offline-cached bundle. Today only needs the
// session illustrations, so keep these out of the initial app shell.
const pictures = import.meta.glob<string>('../assets/training/exercises/*.svg', {
  query: '?inline',
  import: 'default',
  eager: true,
})

export function ExerciseArt({
  name,
  muscle,
  size = 44,
}: {
  name: string
  muscle?: string
  size?: number
}) {
  // Punctuation varies between imported and locally created exercises.
  // This lookup never changes the exercise name or its database identity.
  const slug = normalizedExerciseName(name).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const src = pictures[`../assets/training/exercises/${slug}.svg`]
  return src ? (
    <Illustration src={src} size={size} />
  ) : (
    <Muscle type={sessionMuscle(muscle || name)} size={size} />
  )
}
