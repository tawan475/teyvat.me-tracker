/**
 * Which weekly bosses the account has claimed since the weekly reset, read
 * from its captures: a boss's materials come only from its claim (one a
 * week), so an account that has more of them than in the capture before
 * claimed it in between. What it has is what it holds plus what its
 * characters' talents took: a drop spent at once never shows in the bag.
 * Dream Solvent turns one of a boss's materials into another of the same
 * boss, so that sum rises for nothing else. Capture sends how many claims
 * were used, not whose.
 */

import type { MaterialsHistory } from './materials-history'

/** Weekly boss claims at half price each week (the game's own number since 1.5). */
export const HALF_PRICE_CLAIMS = 3

/**
 * Weekly bosses claimed this week by the game's count, and how many of them
 * are at half price. Capture up to 1.18.14 takes the smaller of the two
 * numbers for the claims, so five claims of three arrive as 3 of 5.
 * Before Capture 1.14.0 (no `used`) `left` held the claims.
 */
export function weeklyClaimCount(b: { left: number; limit: number; used?: number }): {
  claims: number
  limit: number
} {
  if (b.limit > HALF_PRICE_CLAIMS) return { claims: b.limit, limit: HALF_PRICE_CLAIMS }
  return { claims: b.used ?? b.left, limit: b.limit }
}

/** Talent levels as GOOD has them (without the constellations' +3). */
export interface Talents {
  auto: number
  skill: number
  burst: number
}

export interface WeekCaptures {
  history: MaterialsHistory
  /** For each entry of `history.times`: when its counts were last confirmed (epoch ms). */
  seen: readonly number[]
  /** For each entry of `history.times`: the roster's talents by character; null when not shared. */
  talents: readonly (ReadonlyMap<string, Talents> | null)[]
  /**
   * Claims the game had counted at the first capture after the reset, when
   * that one was taken at a login (the count is fresh then).
   */
  claimsAtLogin?: number
}

interface Boss {
  key: string
  items: readonly { key: string }[]
}
interface Level {
  items: readonly { material: { key: string }; count: number }[]
}
/** What the planner's data says a character's talents cost, level by level. */
interface Character {
  key: string
  talents: { normal: readonly Level[]; skill: readonly Level[]; burst: readonly Level[] }
}

/** Per character: the boss its talents need, and how many of its drops each talent took by level. */
export type BossCosts = ReadonlyMap<
  string,
  { boss: string; auto: readonly number[]; skill: readonly number[]; burst: readonly number[] }
>

/**
 * `BossCosts` of the planner's characters. The Traveler is left out: a
 * switch of element swaps all three talents, which would read as a claim.
 */
export function bossCosts(bosses: readonly Boss[], characters: Iterable<Character>): BossCosts {
  const bossOf = new Map(bosses.flatMap((b) => b.items.map((i) => [i.key, b.key] as const)))
  const out = new Map<string, { boss: string; auto: number[]; skill: number[]; burst: number[] }>()
  for (const c of characters) {
    if (c.key.startsWith('Traveler')) continue
    let boss: string | undefined
    const taken = (levels: readonly Level[]) => {
      let sum = 0
      return levels.map((level) => {
        for (const { material, count } of level.items) {
          const of = bossOf.get(material.key)
          if (of === undefined) continue
          boss = of
          sum += count
        }
        return sum
      })
    }
    const auto = taken(c.talents.normal)
    const skill = taken(c.talents.skill)
    const burst = taken(c.talents.burst)
    if (boss !== undefined) out.set(c.key, { boss, auto, skill, burst })
  }
  return out
}

/**
 * The most one claim brings, with room to spare. A bigger rise is a bag that
 * was incomplete before (a file from a scanner that read part of it).
 */
export const MAX_CLAIM = 8

/**
 * The keys of the bosses claimed since `since` (the weekly reset, epoch ms).
 * Steps between two captures both confirmed after the reset count. Across
 * it, a rise may be last week's claim, and a boss shown as claimed by
 * mistake is worse than one not marked: there the bosses count only when the
 * game counted at least that many claims by then (`claimsAtLogin`), so
 * that all of them are this week's.
 */
export function claimedBosses(
  week: WeekCaptures,
  bosses: readonly Boss[],
  costs: BossCosts,
  since: number,
): Set<string> {
  const { history, seen } = week
  const steps = history.times.length
  /** Drops each boss's characters took, per capture. */
  const spent = week.talents.map((roster) => {
    if (!roster) return null
    const sums = new Map<string, number>()
    for (const [key, levels] of roster) {
      const cost = costs.get(key)
      if (!cost) continue
      const n =
        (cost.auto[levels.auto - 1] ?? 0) +
        (cost.skill[levels.skill - 1] ?? 0) +
        (cost.burst[levels.burst - 1] ?? 0)
      if (n) sums.set(cost.boss, (sums.get(cost.boss) ?? 0) + n)
    }
    return sums
  })
  const claimed = new Set<string>()
  const across = new Set<string>()
  for (const boss of bosses) {
    const held = new Array<number>(steps).fill(0)
    for (const item of boss.items) {
      const series = history.series.get(item.key)
      if (!series) continue
      let next = 0
      let count = 0
      for (let i = 0; i < steps; i++) {
        while (next < series.at.length && series.at[next]! <= i) count = series.value[next++]!
        held[i]! += count
      }
    }
    for (let i = 1; i < steps; i++) {
      const before = spent[i - 1]
      const after = spent[i]
      const took = before && after ? (after.get(boss.key) ?? 0) - (before.get(boss.key) ?? 0) : 0
      const gained = held[i]! - held[i - 1]! + took
      if (gained <= 0 || gained > MAX_CLAIM) continue
      if (seen[i - 1]! >= since) claimed.add(boss.key)
      else if (history.times[i]! >= since) across.add(boss.key)
    }
  }
  if (across.size <= (week.claimsAtLogin ?? 0)) for (const key of across) claimed.add(key)
  return claimed
}
