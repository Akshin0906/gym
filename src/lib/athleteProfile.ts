export const profileFields = [
  { key: 'goals', label: 'Training goals', hint: 'Strength, size or both' },
  { key: 'schedule', label: 'Schedule', hint: 'Days and session length' },
  { key: 'equipment', label: 'Equipment', hint: 'Gym or home equipment' },
  { key: 'preferences', label: 'Preferences', hint: 'Lifts or styles you enjoy' },
  { key: 'limitations', label: 'Limitations', hint: 'Movements to avoid' },
] as const

export type AthleteProfile = Partial<Record<typeof profileFields[number]['key'], string>>
export const PROFILE_FIELD_LIMIT = 400

export function isAthleteProfile(value: unknown): value is AthleteProfile {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    Object.entries(value).every(([key, text]) =>
      profileFields.some(field => field.key === key) &&
      typeof text === 'string' && text.length <= PROFILE_FIELD_LIMIT,
    )
}

export function cleanProfile(profile: AthleteProfile = {}): AthleteProfile {
  const result: AthleteProfile = {}
  for (const { key } of profileFields) {
    const text = profile[key]?.trim()
    if (text) result[key] = text
  }
  return result
}
