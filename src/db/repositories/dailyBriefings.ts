import { db } from '../schema'
import type { DailyBriefing } from '../types'
import { sanitizeBriefing } from '../../lib/briefingFields'

export async function upsertDailyBriefing(
  briefing: DailyBriefing,
): Promise<void> {
  await db.dailyBriefings.put(briefing)
}

export async function getLatestDailyBriefing(): Promise<
  DailyBriefing | undefined
> {
  const latest = await db.dailyBriefings.orderBy('briefingDate').reverse().first()
  return latest && sanitizeBriefing(latest)
}
