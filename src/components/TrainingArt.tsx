import { Dumbbell } from 'lucide-react'

// Bundle the illustrations with the app so the offline shell never has to
// make a request the first time an exercise is opened at the gym.
const icons = import.meta.glob<string>('../assets/training/*.svg', {
  query: '?inline',
  import: 'default',
  eager: true,
})

// Decorative only. Exercise metadata and training totals come from the database.
export function sessionMuscle(name: string) {
  if (/\b(legs?|lower|quads?|hamstrings?|glutes?|calves|squats?)\b/i.test(name))
    return 'Legs'
  if (/\b(pull|back|lats?|traps?)\b/i.test(name)) return 'Pull'
  if (/\b(push|chest|upper|shoulders?|bench)\b/i.test(name)) return 'Push'
  if (/\b(arms?|biceps|triceps|forearms?)\b/i.test(name)) return 'Arms'
  return 'General'
}

export function Illustration({ src, size }: { src?: string; size: number }) {
  if (!src) {
    return (
      <span
        className="training-art training-fallback"
        aria-hidden
        style={{ width: size, height: size }}
      >
        <Dumbbell size="72%" strokeWidth={1.8} />
      </span>
    )
  }
  return (
    <img
      src={src}
      className="training-art"
      alt=""
      width={size}
      height={size}
      draggable={false}
    />
  )
}

export function Muscle({
  type = 'Push',
  size = 60,
}: {
  type?: string
  size?: number
}) {
  const src = icons[`../assets/training/${type.toLowerCase()}.svg`]
  return <Illustration src={src} size={size} />
}
