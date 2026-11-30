import { describe, expect, it } from 'vitest'
import { encodeChestStore, handChest, toBase64, type ChestRecord } from '@gdt/shared'
import {
  CHEST_MATCH_DISTANCE,
  OWN_CHEST_BASE,
  OWN_KIND_BASE,
  bulkPick,
  chestCandidates,
  chestFacts,
  closedByCapture,
  decodeChestScene,
  dropItems,
  isOwnChest,
  matchChests,
  orderDrops,
  ownChestGroup,
  ownChestKinds,
  shownFound,
} from '../map-chests'
import { markerGroup, type MarkerGroup, type MarkerKind } from '../map-markers'

// Synthetic layouts only: made-up positions, groups and configs.

const record = (x: number, z: number, over: Partial<ChestRecord> = {}): ChestRecord => ({
  group: 1,
  config: 1,
  tier: 1,
  x,
  y: 0,
  z,
  status: 'seen',
  at: 1_796_000_000,
  seenAt: 1_796_000_000,
  state: 0,
  openedAt: 0,
  gadget: 0,
  drops: [],
  dropsAt: 0,
  ...over,
})

/** A group of points `[n, kind, x, z, floor?, area?]`. */
function group(points: [number, number, number, number, number?, number?][]): MarkerGroup {
  const g = markerGroup(points.length)
  points.forEach(([n, kind, x, z, floor, area], i) => {
    g.n[i] = n
    g.kind[i] = kind
    g.x[i] = x
    g.z[i] = z
    g.floor[i] = floor ?? 0
    g.area[i] = area ?? 0
  })
  return g
}

const all = () => true
const candidates = (...groups: MarkerGroup[]) => chestCandidates(groups, all)

describe('matching chests to markers', () => {
  it('matches a chest to the marker on its spot', () => {
    const m = matchChests([record(100, 200)], candidates(group([[7, 1, 101, 199]])))
    expect([...m.byMarker]).toEqual([[7, 0]])
    expect(m.own).toEqual([])
  })

  it('keeps a chest farther than the match distance as an own chest', () => {
    const far = CHEST_MATCH_DISTANCE + 0.5
    const m = matchChests([record(0, 0)], candidates(group([[7, 1, far, 0]])))
    expect(m.byMarker.size).toBe(0)
    expect(m.own).toEqual([0])
  })

  it('never cross-matches dense pairs 8 units apart', () => {
    // Four chests in a row 8 apart, each with its marker 1 unit off.
    const chests = [0, 8, 16, 24].map((x, i) => record(x, 0, { config: i + 1 }))
    const markers = group([
      [1, 1, 1, 0],
      [2, 1, 9, 0],
      [3, 1, 17, 0],
      [4, 1, 23, 0],
    ])
    const m = matchChests(chests, candidates(markers))
    expect([...m.byMarker].sort((a, b) => a[0] - b[0])).toEqual([
      [1, 0],
      [2, 1],
      [3, 2],
      [4, 3],
    ])
  })

  it('leaves a chest halfway between two markers unmatched', () => {
    const m = matchChests(
      [record(4, 0)],
      candidates(
        group([
          [1, 1, 0, 0],
          [2, 1, 8, 0],
        ]),
      ),
    )
    expect(m.byMarker.size).toBe(0)
    expect(m.own).toEqual([0])
  })

  it('needs the second-nearest marker twice as far', () => {
    // Nearest at 3, second at 5 (< 6): not sure enough.
    const near = matchChests(
      [record(0, 0)],
      candidates(
        group([
          [1, 1, 3, 0],
          [2, 1, -5, 0],
        ]),
      ),
    )
    expect(near.byMarker.size).toBe(0)
    // Second at 6: taken.
    const sure = matchChests(
      [record(0, 0)],
      candidates(
        group([
          [1, 1, 3, 0],
          [2, 1, -6, 0],
        ]),
      ),
    )
    expect([...sure.byMarker]).toEqual([[1, 0]])
  })

  it('takes a marker only for its own nearest chest (two chests near one marker)', () => {
    const m = matchChests(
      [record(5, 0, { config: 1 }), record(1, 0, { config: 2 })],
      candidates(group([[1, 1, 0, 0]])),
    )
    expect([...m.byMarker]).toEqual([[1, 1]])
    expect(m.own).toEqual([0])
  })

  it('never matches two markers on the same spot', () => {
    const m = matchChests(
      [record(0, 0)],
      candidates(
        group([
          [1, 1, 0, 0],
          [2, 7, 0, 0],
        ]),
      ),
    )
    expect(m.byMarker.size).toBe(0)
  })

  it('matches puzzle markers as well as chests, across files', () => {
    const chests = group([[1, 1, 500, 500]])
    const puzzles = group([[900, 8, 0, 0]])
    const m = matchChests([record(0.5, 0.5)], candidates(chests, puzzles))
    expect([...m.byMarker]).toEqual([[900, 0]])
  })

  it("keeps only a picked floor's markers and those of unknown floor", () => {
    const markers = group([
      [1, 1, 0, 0, 0],
      [2, 1, 300, 0, 5001],
      [3, 1, 600, 0, -1],
    ])
    const picked = (floor: number) => floor === 5001 || floor === -1
    const m = matchChests(
      [record(0, 0), record(300, 0, { config: 2 }), record(600, 0, { config: 3 })],
      chestCandidates([markers], picked),
    )
    expect([...m.byMarker].sort((a, b) => a[0] - b[0])).toEqual([
      [2, 1],
      [3, 2],
    ])
    expect(m.own).toEqual([0])
  })

  it('never reads the tier (the gadget level is not the reward tier)', () => {
    const m = matchChests([record(0, 0, { tier: 4 })], candidates(group([[1, 1, 0, 0]])))
    expect([...m.byMarker]).toEqual([[1, 0]])
  })

  it('matches 12,000 chests against 4,000 markers in one pass', () => {
    const records: ChestRecord[] = []
    const points: [number, number, number, number][] = []
    for (let i = 0; i < 12_000; i++) {
      const x = (i % 120) * 40
      const z = Math.floor(i / 120) * 40
      records.push(record(x, z, { config: i + 1 }))
      if (i % 3 === 0) points.push([i + 1, 1, x + 1, z])
    }
    const m = matchChests(records, candidates(group(points)))
    expect(m.byMarker.size).toBe(4_000)
    expect(m.own.length).toBe(8_000)
  })
})

describe('what the map shows', () => {
  const records = [
    record(0, 0, { config: 1, status: 'opened', openedAt: 1_796_000_100 }),
    record(100, 0, { config: 2, status: 'seen' }),
    record(200, 0, { config: 3, status: 'opened' }),
    record(300, 0, { config: 4, status: 'seen' }),
  ]
  const markers = group([
    [1, 1, 0, 0],
    [2, 1, 100, 0],
    [3, 1, 999, 999],
  ])
  const match = matchChests(records, candidates(markers))

  it('takes the store for matched markers, the hand marks elsewhere', () => {
    // Marker 2 is marked by hand, but Capture saw its chest closed after (D27).
    const found = shownFound(new Set([2, 3]), records, match)
    expect(found.has(1)).toBe(true)
    expect(found.has(2)).toBe(false)
    expect(found.has(3)).toBe(true)
  })

  it('counts opened own chests as found', () => {
    const found = shownFound(new Set(), records, match)
    // Own chests: records 2 and 3, numbered by their place in `own`.
    expect(match.own).toEqual([2, 3])
    expect(found.has(OWN_CHEST_BASE)).toBe(true)
    expect(found.has(OWN_CHEST_BASE + 1)).toBe(false)
  })

  it('gives the hand marks back untouched when the store has nothing', () => {
    const marks = new Set([5])
    expect(shownFound(marks, [], { byMarker: new Map(), own: [] })).toBe(marks)
  })

  it('lists the markers whose chest Capture last saw closed', () => {
    expect([...closedByCapture(records, match)]).toEqual([2])
  })

  it('draws own chests at their spot with the kind of their tier (5: the Luxurious look)', () => {
    const seed: MarkerKind[] = [1, 2, 3, 4].map((tier) => ({
      id: tier,
      group: 'chests',
      ref: `chest.t${tier}`,
      icon: 'UI_Icon_Chest_Normal',
      host: 'g',
      fit: 0.85,
      tier,
      round: false,
      n: 1,
    }))
    const { kinds, seedOf } = ownChestKinds({ kinds: seed })
    expect(kinds.map((k) => [k.id, k.tier])).toEqual([
      [OWN_KIND_BASE + 1, 1],
      [OWN_KIND_BASE + 2, 2],
      [OWN_KIND_BASE + 3, 3],
      [OWN_KIND_BASE + 4, 4],
      [OWN_KIND_BASE + 5, 4],
    ])
    expect(seedOf.get(OWN_KIND_BASE + 5)?.id).toBe(4)
    expect(kinds.every((k) => k.ref.startsWith('chest.'))).toBe(true)
    const own = [record(5, 6, { tier: 5 }), record(7, 8, { tier: 2 })]
    const g = ownChestGroup(own, [0, 1], kinds)
    expect([...g.n]).toEqual([OWN_CHEST_BASE, OWN_CHEST_BASE + 1])
    expect([...g.kind]).toEqual([OWN_KIND_BASE + 5, OWN_KIND_BASE + 2])
    expect([g.x[0], g.z[0], g.area[0]]).toEqual([5, 6, 0])
    expect(isOwnChest(OWN_CHEST_BASE + 1)).toBe(true)
    expect(isOwnChest(42)).toBe(false)
  })
})

describe('the card', () => {
  it('says when Capture last saw it closed (seenAt, not at), and the opening with its drops', () => {
    const r = record(0, 0, {
      status: 'opened',
      at: 1_796_000_900,
      seenAt: 1_795_999_000,
      openedAt: 1_796_000_000,
      drops: [201, 2, 202, 1234],
      dropsAt: 1_796_000_900,
    })
    expect(chestFacts(r)).toEqual({
      opened: true,
      seenAt: 1_795_999_000_000,
      openedAt: 1_796_000_000_000,
      drops: [201, 2, 202, 1234],
    })
  })

  it('has no "Capture saw it" time for a chest no capture saw closed', () => {
    const r = record(0, 0, {
      status: 'opened',
      at: 1_796_000_900,
      seenAt: 0,
      openedAt: 1_796_000_900,
    })
    const facts = chestFacts(r)
    expect(facts.seenAt).toBeNull()
    expect(facts.openedAt).toBe(1_796_000_900_000)
    // Through the store too.
    const back = decodeChestScene(toBase64(encodeChestStore([r])))!
    expect(chestFacts(back[0]!).seenAt).toBeNull()
  })

  it('has no opening and no drops for a chest seen closed', () => {
    const facts = chestFacts(record(0, 0))
    expect(facts.opened).toBe(false)
    expect(facts.openedAt).toBeNull()
    expect(facts.drops).toEqual([])
  })

  it('reads a hand opening through the store as opened (no drops: unknown)', () => {
    const opened = handChest(record(0, 0), true, 1_796_001_000)!
    const back = decodeChestScene(toBase64(encodeChestStore([opened])))!
    const facts = chestFacts(back[0]!)
    expect(facts.opened).toBe(true)
    expect(facts.seenAt).toBe(1_796_000_000_000)
    expect(facts.openedAt).toBe(1_796_001_000_000)
    expect(facts.drops).toEqual([])
  })

  it('orders drops Mora, Primogems, then by rarity, unknown ids last as plain counts', () => {
    const rarity = new Map([
      [104002, 3],
      [104003, 4],
      [201, 5],
      [202, 3],
    ])
    const rows = orderDrops([201, 2, 202, 300, 999999, 1, 104002, 3, 104003, 1], (id) =>
      rarity.get(id),
    )
    expect(rows.map((r) => r.id)).toEqual([202, 201, 104003, 104002, 999999])
    expect(rows.at(-1)).toEqual({ id: 999999, count: 1, known: false, rarity: 0 })
  })
})

describe('bulk mark', () => {
  // Kinds 1 and 2 of one group; areas 10 and 20; marker 0-area points stay under a filter.
  const file = group([
    [1, 1, 0, 0, 0, 10],
    [2, 1, 0, 0, 0, 20],
    [3, 2, 0, 0, 0, 10],
    [4, 1, 0, 0, 0, 0],
    [5, 1, 0, 0, 0, 10],
    [6, 1, 0, 0, 0, 10],
  ])

  it('picks the kinds switched on, inside the filter, not found yet', () => {
    const pick = bulkPick(file, new Set([1]), new Set([10]), new Set([5]), new Set())
    expect(pick).toEqual({ ns: [1, 4, 6], skipped: 0 })
  })

  it('takes the whole map without a filter', () => {
    expect(bulkPick(file, new Set([1, 2]), null, new Set(), new Set()).ns).toEqual([
      1, 2, 3, 4, 5, 6,
    ])
  })

  it('leaves chests Capture saw still closed unmarked, and counts them', () => {
    const pick = bulkPick(file, new Set([1]), null, new Set(), new Set([2, 6]))
    expect(pick).toEqual({ ns: [1, 4, 5], skipped: 2 })
  })

  it('is empty when everything shown is found', () => {
    const pick = bulkPick(file, new Set([2]), null, new Set([3]), new Set())
    expect(pick).toEqual({ ns: [], skipped: 0 })
  })
})

describe('drop items', () => {
  it('names materials and weapons by item id, materials first', () => {
    const items = dropItems(
      [
        ['Mora', 202],
        ['MysticEnhancementOre', 104013],
      ],
      [
        ['DullBlade', 11101],
        ['Clash', 202],
      ],
    )
    expect(items.get(202)).toEqual({ key: 'Mora', weapon: false })
    expect(items.get(11101)).toEqual({ key: 'DullBlade', weapon: true })
    expect(items.get(5)).toBeUndefined()
  })
})
