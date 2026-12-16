import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  addLiveWishes,
  confirmLiveWishes,
  decodeWishLive,
  encodeWishLive,
  liveWishSchema,
  liveWishesRequest,
  matchLiveWishes,
  resolveWishItem,
  withLiveWishes,
  type LiveWish,
  type UigfGachaType,
  type WishLive,
  type WishPull,
} from '../src'

const FURINA = 10_000_089
const TEN = [14302, 15401, 14302, 12305, FURINA, 15301, 12305, 11301, 15302, 13303]
const T = 1_797_392_365
const TZ = 8
const wall = (utc: number) => utc + TZ * 3600

let nextId = 1_797_000_000_000_000_000n
/** Official pulls of one reply, `late` seconds after its header time. */
function official(utc: number, items: number[], late = 0, gachaType: 301 | 400 | 302 = 301) {
  return items.map(
    (itemId): WishPull => ({
      id: nextId++,
      time: wall(utc) + late,
      gachaType,
      item: resolveWishItem({ name: '', itemId }),
    }),
  )
}
const on = (pulls: WishPull[], banner: UigfGachaType = 301) => new Map([[banner, pulls]])
const live = (...wishes: LiveWish[]): WishLive => ({ wishes, marks: [] })

describe('live wishes', () => {
  it('reads the fixture Capture is pinned to', () => {
    const { request } = JSON.parse(
      readFileSync(new URL('./fixtures/live-wishes.json', import.meta.url), 'utf8'),
    ) as { request: unknown }
    const body = liveWishesRequest.parse(request)
    expect(body.uid).toBe('812345678')
    expect(body.wishes.map((w) => liveWishSchema.safeParse(w).success)).toEqual([true, true])
  })

  it('stores and reads back', () => {
    const value: WishLive = {
      wishes: [
        [T, 301, TEN, 1],
        [T + 40, 302, [11301], null],
      ],
      marks: [[0, [[wall(T - 900), FURINA]]]],
    }
    expect(decodeWishLive(encodeWishLive(value))).toEqual(value)
    expect(() => decodeWishLive(new Uint8Array([9]))).toThrow()
  })

  it('takes a wish once, in time order', () => {
    const a: LiveWish = [T, 301, TEN, 1]
    const b: LiveWish = [T - 9, 301, [11301], 0]
    const first = addLiveWishes([a], [a, b, b])
    expect(first).toEqual({ wishes: [b, a], added: 1 })
  })

  it('matches by items near the time, also across two seconds and backwards', () => {
    const pulls = [...official(T, TEN.slice(0, 6), 0), ...official(T, TEN.slice(6), 1)]
    const wish: LiveWish = [T, 301, TEN, 1]
    expect(matchLiveWishes(pulls, [wish], TZ).matched).toEqual([{ wish, at: 0 }])
    expect(matchLiveWishes(official(T, [...TEN].reverse(), 2), [wish], TZ).rest).toEqual([])
    expect(matchLiveWishes(official(T, TEN, 6), [wish], TZ).rest).toEqual([wish])
    expect(matchLiveWishes(official(T, TEN, 0, 400), [wish], TZ).rest).toEqual([wish])
  })

  it('gives equal single wishes a record each', () => {
    const wishes: LiveWish[] = [
      [T, 301, [11301], 0],
      [T + 2, 301, [11301], 0],
      [T + 4, 301, [11301], 0],
    ]
    const pulls = [...official(T, [11301]), ...official(T + 2, [11301])]
    const { matched, rest } = matchLiveWishes(pulls, wishes, TZ)
    expect(matched.map((m) => m.at)).toEqual([0, 1])
    expect(rest).toEqual([wishes[2]])
  })

  it('matches an item neither side of the table knows', () => {
    const pulls = official(T, [11301])
    pulls[0]!.item = resolveWishItem({ name: 'Someone New', itemType: 'Character', rank: 5 })
    expect(matchLiveWishes(pulls, [[T, 301, [10_000_998], null]], TZ).rest).toEqual([])
    expect(matchLiveWishes(pulls, [[T, 301, [11301], null]], TZ).rest).toHaveLength(1)
  })

  it('keeps what a reply said of a 5★ once the record is there', () => {
    const state = live([T, 301, TEN, 1], [T + 600, 301, [11301], 0], [T + 700, 301, [11301], 0])
    const pulls = [...official(T, TEN, 1), ...official(T + 600, [11301])]
    const after = confirmLiveWishes(state, on(pulls), TZ)
    expect(after.wishes).toEqual([state.wishes[2]])
    expect(after.marks).toEqual([[1, [[wall(T) + 1, FURINA]]]])
    const read = withLiveWishes(on(pulls), after, TZ).get(301)!
    expect(read.filter((p) => p.reply?.radiance).map((p) => p.item.key)).toEqual(['Furina'])
    expect(read.filter((p) => p.live)).toHaveLength(1)
    expect(confirmLiveWishes(after, new Map(), TZ)).toBe(after)
  })

  it('drops an unmatched wish only well inside what a full sync brought', () => {
    const state = live([T, 301, [11301], 0])
    const pulls = on([...official(T - 3600, [12305]), ...official(T + 3600, [12305])])
    const range = (from: number, to: number) =>
      new Map([[301 as const, [wall(from), wall(to)] as const]])
    expect(confirmLiveWishes(state, pulls, TZ)).toBe(state)
    expect(confirmLiveWishes(state, pulls, TZ, range(T - 3600, T + 2))).toBe(state)
    expect(confirmLiveWishes(state, pulls, TZ, range(T - 3600, T + 3600)).wishes).toEqual([])
  })

  it('shows the rest in their place in time, never as official pulls', () => {
    const pulls = [...official(T - 60, [12305]), ...official(T + 60, [12305])]
    const state = live([T, 301, TEN, 1], [T, 302, [11301], null])
    const read = withLiveWishes(on(pulls), state, TZ)
    const list = read.get(301)!
    expect(list.map((p) => p.item.itemId)).toEqual([12305, ...TEN, 12305])
    expect(list.filter((p) => p.live)).toHaveLength(10)
    expect(new Set(list.map((p) => p.id)).size).toBe(12)
    expect(read.get(302)).toMatchObject([{ live: true, gachaType: 302 }])
    expect(pulls).toHaveLength(2)
    const official301 = withLiveWishes(on(pulls), state, TZ, false)
    expect(official301.get(301)).toEqual(pulls)
    expect(official301.has(302)).toBe(false)
  })
})
