/**
 * Live wishes (docs/plans/live-wishes.md): wishes as the game's own reply
 * told them to Teyvat.me Capture, kept apart from the official history until
 * its records arrive, and what that reply alone says: whether a Character
 * Event 5★ was Capturing Radiance.
 *
 * The same join runs in the Worker (a sync drops the wishes it confirmed)
 * and wherever a history is read (the rest are shown among the pulls).
 */

import { deflate, inflate } from '../codec/deflate'
import { CorruptDataError } from '../codec/bytes'
import { resolveWishItem, type WishItem } from './items'
import {
  comparePulls,
  isGachaType,
  syntheticWishId,
  uigfGachaType,
  type GachaType,
  type UigfGachaType,
  type WishPull,
} from './pulls'

/** One reply: Unix seconds (UTC), its banner, the item ids in order, the flag (null: not told). */
export type LiveWish = [time: number, gachaType: GachaType, items: number[], flag: 0 | 1 | null]

/** What a confirmed reply said: its 5★ pulls by time (the history's clock) and item id. */
export type RadianceMark = [flag: 0 | 1, fives: [time: number, itemId: number][]]

export interface WishLive {
  /** Not in the official history yet, oldest first. */
  wishes: LiveWish[]
  marks: RadianceMark[]
}

/** Unconfirmed wishes an account may hold. */
export const LIVE_WISHES_MAX = 3_000
/** An official record is within this many seconds of its reply's header time. */
export const LIVE_WISH_TOLERANCE = 5
/** Live pulls' synthetic ids start here within their second, clear of a file's. */
const LIVE_SEQ = 1_000

export const emptyWishLive = (): WishLive => ({ wishes: [], marks: [] })

/** `wish_live.data`: a format byte (1 = JSON, raw DEFLATE), then the body. */
export function encodeWishLive(live: WishLive): Uint8Array {
  const body = deflate(new TextEncoder().encode(JSON.stringify([live.wishes, live.marks])))
  const out = new Uint8Array(body.length + 1)
  out[0] = 1
  out.set(body, 1)
  return out
}

export function decodeWishLive(data: Uint8Array): WishLive {
  if (data[0] !== 1) throw new CorruptDataError(`Unknown live wishes format ${data[0]}`)
  const [wishes, marks] = JSON.parse(new TextDecoder().decode(inflate(data.subarray(1)))) as [
    LiveWish[],
    RadianceMark[],
  ]
  return { wishes, marks }
}

const wishKey = (w: LiveWish) => `${w[0]}|${w[1]}|${w[2].join()}`

/** Adds replies not held yet (the same time, banner and items = the same one), oldest first. */
export function addLiveWishes(
  held: readonly LiveWish[],
  incoming: readonly LiveWish[],
): { wishes: LiveWish[]; added: number } {
  const keys = new Set(held.map(wishKey))
  const wishes = [...held]
  for (const wish of incoming) {
    const key = wishKey(wish)
    if (keys.has(key)) continue
    keys.add(key)
    wishes.push(wish)
  }
  wishes.sort((a, b) => a[0] - b[0])
  return { wishes, added: wishes.length - held.length }
}

/** An item told by id alone: one the table does not know yet is named by its id. */
function liveItem(itemId: number): WishItem {
  return resolveWishItem({
    name: String(itemId),
    itemType: itemId >= 10_000_000 ? 'Character' : 'Weapon',
    itemId,
  })
}

/** The first pull at or after `time`. */
function lowerBound(pulls: readonly WishPull[], time: number): number {
  let lo = 0
  let hi = pulls.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (pulls[mid]!.time < time) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * Whether the pulls from `at` are the wish's, in any order (a file may list
 * a ten-pull backwards). An item a record names but the table does not know
 * has no id (0): it stands for one live item the table does not know either.
 */
function sameItems(pulls: readonly WishPull[], at: number, ids: readonly number[]): boolean {
  const left = [...ids]
  let unnamed = 0
  for (let i = 0; i < ids.length; i++) {
    const { itemId } = pulls[at + i]!.item
    if (itemId === 0) {
      unnamed++
      continue
    }
    const found = left.indexOf(itemId)
    if (found < 0) return false
    left.splice(found, 1)
  }
  return left.length === unnamed && left.every((id) => !liveItem(id).known)
}

export interface LiveMatch {
  wish: LiveWish
  /** The index of its first official pull. */
  at: number
}

/**
 * One banner's live wishes against its official pulls (in pull order):
 * oldest first, each takes the first run of its items within the tolerance
 * that no other took.
 */
export function matchLiveWishes(
  pulls: readonly WishPull[],
  wishes: readonly LiveWish[],
  timezone: number,
): { matched: LiveMatch[]; rest: LiveWish[] } {
  const matched: LiveMatch[] = []
  const rest: LiveWish[] = []
  const taken = new Set<number>()
  for (const wish of wishes) {
    const [utc, gachaType, ids] = wish
    const time = utc + timezone * 3600
    let at = -1
    for (
      let i = lowerBound(pulls, time - LIVE_WISH_TOLERANCE);
      i + ids.length <= pulls.length &&
      pulls[i + ids.length - 1]!.time <= time + LIVE_WISH_TOLERANCE;
      i++
    ) {
      let free = true
      for (let k = i; k < i + ids.length && free; k++) {
        free = !taken.has(k) && pulls[k]!.gachaType === gachaType
      }
      if (free && sameItems(pulls, i, ids)) {
        at = i
        break
      }
    }
    if (at < 0) {
      rest.push(wish)
      continue
    }
    for (let k = at; k < at + ids.length; k++) taken.add(k)
    matched.push({ wish, at })
  }
  return { matched, rest }
}

/** What a matched reply leaves behind; null when it says nothing about a 5★. */
function markOf(pulls: readonly WishPull[], { wish, at }: LiveMatch): RadianceMark | null {
  const flag = wish[3]
  if (flag === null || uigfGachaType(wish[1]) !== 301) return null
  const fives = pulls
    .slice(at, at + wish[2].length)
    .filter((p) => p.item.rank === 5)
    .map((p): [number, number] => [p.time, p.item.itemId])
  return fives.length > 0 ? [flag, fives] : null
}

/**
 * Drops what the official pulls confirm, leaving marks. `pulls` holds the
 * banners at hand, each from some point to its end. `covered` gives, per
 * banner, the time range a sync of the game's own history just brought
 * without gaps: a wish well inside it that nothing matched was not this
 * account's, and goes too. Returns the same object when nothing changes.
 */
export function confirmLiveWishes(
  live: WishLive,
  pulls: ReadonlyMap<UigfGachaType, readonly WishPull[]>,
  timezone: number,
  covered: ReadonlyMap<UigfGachaType, readonly [from: number, to: number]> = new Map(),
): WishLive {
  if (live.wishes.length === 0) return live
  const gone = new Set<LiveWish>()
  const marks = [...live.marks]
  const known = new Set(marks.map((m) => JSON.stringify(m)))
  for (const [banner, list] of pulls) {
    const own = live.wishes.filter((w) => uigfGachaType(w[1]) === banner)
    const { matched, rest } = matchLiveWishes(list, own, timezone)
    for (const match of matched) {
      gone.add(match.wish)
      const mark = markOf(list, match)
      const key = JSON.stringify(mark)
      if (mark && !known.has(key)) {
        known.add(key)
        marks.push(mark)
      }
    }
    const range = covered.get(banner)
    if (!range) continue
    for (const wish of rest) {
      const time = wish[0] + timezone * 3600
      if (time - LIVE_WISH_TOLERANCE > range[0] && time + LIVE_WISH_TOLERANCE < range[1]) {
        gone.add(wish)
      }
    }
  }
  if (gone.size === 0) return live
  return { wishes: live.wishes.filter((w) => !gone.has(w)), marks }
}

/**
 * The history as it is read: official pulls carrying what their reply said
 * (`reply`), and, with `pending`, the wishes the official history lacks in
 * their place in time (`live`).
 */
export function withLiveWishes(
  banners: ReadonlyMap<UigfGachaType, readonly WishPull[]>,
  live: WishLive,
  timezone: number,
  pending = true,
): Map<UigfGachaType, readonly WishPull[]> {
  const out = new Map(banners)
  const perBanner = new Map<UigfGachaType, LiveWish[]>()
  for (const wish of live.wishes) {
    if (!isGachaType(wish[1])) continue
    const banner = uigfGachaType(wish[1])
    const list = perBanner.get(banner)
    if (list) list.push(wish)
    else perBanner.set(banner, [wish])
  }
  if (live.marks.length > 0 && !perBanner.has(301)) perBanner.set(301, [])
  for (const [banner, wishes] of perBanner) {
    const pulls = [...(banners.get(banner) ?? [])]
    const { matched, rest } = matchLiveWishes(pulls, wishes, timezone)
    const marks = banner === 301 ? [...live.marks] : []
    for (const match of matched) {
      const mark = markOf(pulls, match)
      if (mark) marks.push(mark)
    }
    for (const [flag, fives] of marks) {
      const reply = { radiance: flag === 1 }
      for (const [time, itemId] of fives) {
        for (let i = lowerBound(pulls, time); pulls[i]?.time === time; i++) {
          const { item } = pulls[i]!
          if (item.rank === 5 && (itemId === 0 || item.itemId === itemId)) {
            pulls[i] = { ...pulls[i]!, reply }
          }
        }
      }
    }
    if (pending) {
      const perSecond = new Map<number, number>()
      for (const [utc, gachaType, ids, flag] of rest) {
        const time = utc + timezone * 3600
        const reply = flag === null ? undefined : { radiance: flag === 1 }
        for (const itemId of ids) {
          const n = perSecond.get(time) ?? LIVE_SEQ
          perSecond.set(time, n + 1)
          pulls.push({
            id: syntheticWishId(banner, time, n),
            time,
            gachaType,
            item: liveItem(itemId),
            live: true,
            ...(reply ? { reply } : {}),
          })
        }
      }
      if (rest.length > 0) pulls.sort(comparePulls)
    }
    if (pulls.length > 0) out.set(banner, pulls)
  }
  return out
}
