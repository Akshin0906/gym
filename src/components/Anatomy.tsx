import { useId } from 'react'
import type { MuscleGroup } from '../db/types'
import { MUSCLE_LABEL } from '../lib/muscles'
import type { MuscleActivity } from '../lib/trainingProgress'

// The left and right silhouettes share one outline. Muscle groups use separate paths on each view.
const mask =
  'M80 2 C67 2 65 10 66 21 Q63 20 66 29 L69 31 L70 41 Q67 46 54 49 C42 49 36 57 36 72 Q29 82 26 100 C18 110 17 124 12 138 C5 145 3 151 3 158 Q5 161 8 154 L8 168 Q9 173 11 166 L12 159 L13 171 Q16 174 16 166 L17 160 L18 169 Q21 171 21 165 L22 155 L23 162 Q26 164 26 160 L25 150 L26 141 Q41 117 41 106 Q51 97 54 82 L59 111 Q59 124 53 141 C45 168 53 193 56 211 Q56 222 57 228 C51 250 59 261 61 280 L61 293 L51 308 Q49 315 60 314 L71 313 Q76 309 73 296 L72 281 C73 269 80 255 74 232 L74 217 C77 193 75 188 80 166'
const shape = mask + 'L80 2Z'
const head = 'M80 2 C66 2 65 11 66 22 Q63 23 67 29 L69 30 Q75 40 80 40Z'
const neutral = [
  'M69 32 Q76 42 80 41L80 56L70 45Z',
  'M54 212Q66 218 73 210L73 231L66 236Q55 228 54 212',
  'M61 282L73 280L73 298L75 309L67 314L49 315L49 308L61 292Z',
  'M10 140L26 145L29 177L1 175L0 147Z',
]
const front = {
  traps: ['M68 40L76 55L55 50Q62 47 68 40'],
  shoulders: ['M54 49Q35 47 34 78Q50 72 56 61L59 54Z'],
  chest: ['M78.9 58C69 55 62 53 56 63L49 76Q50 84 69 84Q79 84 78.9 75Z'],
  biceps: [
    'M48 75C36 75 30 88 28 103Q33 108 41 99C47 94 49 85 48 75',
    'M49 84L53 85L47 96L39 104Q47 94 49 84',
  ],
  triceps: ['M38 74L32 80L26 100L30 98Q33 84 38 74'],
  forearms: ['M26 98Q30 104 35 105L16 141L10 139Q18 109 26 98', 'M37 103L42 103Q39 127 24 143L18 142Z'],
  abs: [
    'M78.9 86Q72 85 67 89L68 96Q74 94 78.9 95Z',
    'M78.9 97Q73 96 68 98L68 107Q74 106 78.9 106Z',
    'M78.9 108L68 109L68 118L78.9 118Z',
    'M78.9 120L68 120Q69 135 78.9 145Z',
    'M56 88L65 96L66 121L62 128Q58 112 56 88',
    'M61 130L67 125L75 144Z',
  ],
  back: ['M52 81L65 86L65 93L55 86Z'],
  quads: [
    'M56 136C45 156 46 173 56 205L60 208Q54 165 63 148Z',
    'M61 145Q74 164 65 200Q55 180 61 145',
    'M68 165Q69 195 62 207Q68 216 74 207L75 185Z',
    'M65 144Q75 153 71 179L78 194L79 163Z',
  ],
  calves: ['M65 236L57 228Q50 242 61 275Z', 'M70 236L74 230Q81 247 70 277Z'],
}
const back = {
  traps: ['M70 39L53 49L64 56L79 85L79 44Z'],
  shoulders: ['M54 49C42 47 35 58 35 76L48 72L59 56Z'],
  back: [
    'M60 56Q51 65 48 75L59 83L74 79Z',
    'M51 78Q61 89 75 82L79 91L65 117L58 108Z',
    'M65 122L78.7 94L78.7 131L65 132L58 128Z',
  ],
  triceps: ['M38 75Q29 86 27 101L34 93L32 101L39 105Q49 89 47 74Z', 'M50 81Q51 96 41 103Z'],
  forearms: ['M28 100L38 106L18 141L12 139Q15 112 28 100', 'M40 106Q39 121 25 143L20 142Z'],
  glutes: ['M57 130Q69 131 79 137L79 160Q67 168 50 157Q49 144 57 130'],
  hamstrings: [
    'M52 160Q70 165 68 184L62 206Q51 188 52 160',
    'M68 166L78 162L72 210L64 207Q73 181 68 166',
    'M49 163L58 200L56 211Z',
  ],
  calves: [
    'M65 227Q47 238 61 263L66 252Z',
    'M67 226L69 254L75 260Q82 240 67 226',
    'M64 260L68 255L71 264L68 281Z',
  ],
}
const palette = [
  ['#666672', '#3d3e48'],
  ['#a35330', '#793d28'],
  ['#de6b2d', '#a2401e'],
  ['#ff933b', '#ed5919'],
  ['#ffc471', '#ff7824'],
]
export function Anatomy({
  rear,
  selected,
  onPick,
  muscles,
}: {
  rear: boolean
  selected: MuscleGroup
  onPick: (id: MuscleGroup) => void
  muscles: MuscleActivity
}) {
  const id = useId().replace(/[^a-z0-9]/gi, '')
  const group = rear ? back : front
  return (
    <svg
      className="heatmap-figure"
      viewBox="0 0 160 317"
      aria-label={rear ? 'Back muscle diagram' : 'Front muscle diagram'}
      role="group"
    >
      <defs>
        <clipPath id={id + 'clip'}>
          <path d={shape} />
        </clipPath>
        {palette.map(([lit, dim], i) => (
          <linearGradient id={id + i} x1="0" y1="0" x2=".75" y2="1" key={i}>
            <stop stopColor={lit} />
            <stop offset="1" stopColor={dim} />
          </linearGradient>
        ))}
      </defs>
      {[false, true].map((mirror) => (
        <g key={String(mirror)} transform={mirror ? 'translate(160 0) scale(-1 1)' : ''}>
          <g clipPath={'url(#' + id + 'clip)'}>
            <path d={shape} fill="#484951" />
            {[head, ...neutral].map((d, i) => (
              <path d={d} key={i} fill={'url(#' + id + '0)'} stroke="#2b2a30" strokeWidth="1.3" />
            ))}
            {Object.entries(group).map(([key, parts]) => {
              const name = key as MuscleGroup
              const muscle = muscles.find((g) => g.id === name)!
              const active = selected === name
              return (
                <g
                  key={name}
                  onClick={() => onPick(name)}
                  className="heatmap-zone"
                  data-zone={name}
                  fill={'url(#' + id + muscle.level + ')'}
                  stroke={active ? '#ffefd6' : '#242329'}
                  strokeWidth={active ? 1.8 : 1.45}
                  strokeLinejoin="round"
                >
                  <title>
                    {MUSCLE_LABEL[name]} · {muscle.count} direct sets
                  </title>
                  {parts.map((d, k) => (
                    <path d={d} key={k} />
                  ))}
                </g>
              )
            })}
          </g>
        </g>
      ))}
    </svg>
  )
}
