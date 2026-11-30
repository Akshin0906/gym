import type { MuscleGroup } from '../db/types'

export const MUSCLE_ORDER: MuscleGroup[] = [
  'chest',
  'back',
  'shoulders',
  'biceps',
  'triceps',
  'forearms',
  'quads',
  'hamstrings',
  'glutes',
  'calves',
  'abs',
  'traps',
]

export const MUSCLE_LABEL: Record<MuscleGroup, string> = {
  chest: 'Chest',
  back: 'Back',
  shoulders: 'Shoulders',
  biceps: 'Biceps',
  triceps: 'Triceps',
  forearms: 'Forearms',
  quads: 'Quads',
  hamstrings: 'Hamstrings',
  glutes: 'Glutes',
  calves: 'Calves',
  abs: 'Abs',
  traps: 'Traps',
}

// Per-muscle marker colours shared by the Stats charts and the post-workout
// weekly summary, so one muscle reads as the same colour everywhere.
export const MUSCLE_COLORS: Record<MuscleGroup, string> = {
  chest: '#f87171',
  back: '#60a5fa',
  shoulders: '#fbbf24',
  biceps: '#a78bfa',
  triceps: '#f472b6',
  forearms: '#94a3b8',
  quads: '#34d399',
  hamstrings: '#22d3ee',
  glutes: '#fb923c',
  calves: '#a3e635',
  abs: '#e879f9',
  traps: '#facc15',
}

export function normalizeSecondaryMuscles(
  primary: MuscleGroup,
  secondary: MuscleGroup[],
): MuscleGroup[] {
  return Array.from(new Set(secondary)).filter((muscle) => muscle !== primary)
}
