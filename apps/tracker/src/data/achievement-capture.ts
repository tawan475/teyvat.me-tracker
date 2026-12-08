import {
  decodeAchievementTimes,
  decodeAchievements,
  decodeProgress,
  type AchievementTimesSection,
} from '@gdt/shared'
import { loadBundle, loadLive, type AccountRef } from '@/data/account-data'
import {
  captureAchievements,
  newestCounts,
  withLiveAchievements,
  type CapturedAchievements,
} from '@/data/achievement-progress'

/**
 * What the captures say about achievements (the Achievements page and the
 * Collections hub's card): done ids, times, the newest progress on the
 * unfinished ones (Capture 1.7.0) and the counts on finished ones (Capture
 * 1.18.9). One bundle of those sections.
 */
export const NO_CAPTURED_ACHIEVEMENTS: CapturedAchievements = {
  ids: new Set(),
  takenAt: null,
  firstTakenAt: null,
  firstSeen: new Map(),
  lastMissing: new Map(),
  completedAt: new Map(),
}

export async function loadCapturedAchievements(
  a: AccountRef & { latest?: { id: number } | null },
): Promise<CapturedAchievements> {
  const bundle = await loadBundle(a, {
    sections: ['achievements', 'achievementTimes', 'progress'],
  })
  const json = (key: string) => {
    const text = bundle.texts.get(key)
    return text === undefined ? null : JSON.parse(text)
  }
  // Capture 1.7.0: the newest snapshot's progress on unfinished ones.
  const progressKeys = [...bundle.snapshots]
    .reverse()
    .map((s) => s.progress)
    .filter((key): key is string => !!key)
  const decoded = new Map<string, ReturnType<typeof decodeProgress>>()
  const decodeOnce = (key: string) => {
    let parts = decoded.get(key)
    if (!parts) decoded.set(key, (parts = decodeProgress(json(key))))
    return parts
  }
  const parts = progressKeys[0] ? decodeOnce(progressKeys[0]) : null
  const progress = parts?.achievementProgress
    ? new Map(Object.entries(parts.achievementProgress).map(([id, p]) => [Number(id), p]))
    : undefined
  // Capture 1.18.9: the counts on finished ones.
  const counts = newestCounts(progressKeys, (key) => decodeOnce(key).achievementCounts)
  const captured = captureAchievements(
    bundle.snapshots.map((s) => ({
      takenAt: s.takenAt,
      key: s.achievements,
      timesKey: s.achievementTimes,
    })),
    (key) => decodeAchievements(json(key) ?? []),
    (key) => {
      // A delta names its full base, which the bundle carries along.
      const section: AchievementTimesSection = json(key) ?? { i: [], t: [] }
      return decodeAchievementTimes(section, section.b ? json(section.b) : null)
    },
  )
  const snapshots = {
    ...captured,
    ...(progress ? { progress } : {}),
    ...(counts ? { counts } : {}),
  }
  // Live sync: achievements finished since the newest snapshot (Capture 1.15.5).
  const live = await loadLive(a).catch(() => null)
  return withLiveAchievements(snapshots, live, a.latest?.id ?? null)
}
