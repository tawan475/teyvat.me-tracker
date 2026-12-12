import { describe, expect, it } from 'vitest'
import { encodeChestStore, handChest, toBase64, type ChestRecord } from '@gdt/shared'
import { MarkQueue, type MarkTimers } from '../map-marks'
import { demoMapMarks, type StateHolder } from '@/api/demo-store'
import { decodeMarks } from '@gdt/shared/map-marks'
import { fromBase64 } from '@gdt/shared/base64'
import {
  CHEST_MATCH_DISTANCE,
  CHEST_MATCH_FAR,
  chestKindLooks,
  REMARKABLE_LOOK,
  chestLook,
  OWN_CHEST_BASE,
  OWN_KIND_BASE,
  afterFailedChange,
  bulkBlock,
  bulkDirection,
  bulkOffer,
  bulkPick,
  bulkUnmarkBlock,
  bulkUnpick,
  chestCandidates,
  chestFacts,
  chestMatchOf,
  chestPositions,
  closedByCapture,
  decodeChestScene,
  dropItems,
  findOwnChest,
  isOwnChest,
  markBatch,
  matchChests,
  openedInStore,
  orderDrops,
  ownChestGroup,
  ownChestKeyOf,
  ownChestKinds,
  readChestScenes,
  samePlaces,
  shownFound,
} from '../map-chests'
import { matchChestColumns } from '../chest-match'
import { poolPositions } from '../map-pool'
import type { PoolChestRow } from '@gdt/shared/map-pool'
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
  closedAt: 1_796_000_000,
  hand: false,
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

const candidates = (...groups: MarkerGroup[]) => chestCandidates(groups)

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

  it('matches over every floor at once (the floor picked never takes part)', () => {
    const markers = group([
      [1, 1, 0, 0, 0],
      [2, 1, 300, 0, 5001],
      [3, 1, 600, 0, -1],
    ])
    const m = matchChests(
      [record(0, 0), record(300, 0, { config: 2 }), record(600, 0, { config: 3 })],
      chestCandidates([markers]),
    )
    expect([...m.byMarker].sort((a, b) => a[0] - b[0])).toEqual([
      [1, 0],
      [2, 1],
      [3, 2],
    ])
    expect(m.own).toEqual([])
  })

  it('takes the nearest of markers stacked on other floors (equal: the surface one), never an own pin', () => {
    // A surface marker and one underground on the very same spot.
    const stacked = group([
      [1, 1, 0, 0, 5001],
      [2, 1, 0, 0, 0],
    ])
    const m = matchChests([record(0.5, 0)], candidates(stacked))
    expect([...m.byMarker]).toEqual([[2, 0]])
    expect(m.own).toEqual([])
    // The underground one nearer, the surface one 3 units away: the nearer.
    const near = group([
      [1, 1, 1, 0, 5001],
      [2, 1, 3, 0, 0],
    ])
    expect([...matchChests([record(0, 0)], candidates(near)).byMarker]).toEqual([[1, 0]])
    // Stacked, with a second chest underneath: each marker its own nearest chest, the rest own.
    const two = matchChests([record(0.5, 0), record(0.5, 0, { config: 2 })], candidates(stacked))
    expect([...two.byMarker]).toEqual([[2, 0]])
    expect(two.own).toEqual([1])
  })

  it('still needs a same-floor second-nearest twice as far', () => {
    // Nearest on floor 5001 at 3, another on 5001 at 5, a surface one at 4: not sure.
    const m = matchChests(
      [record(0, 0)],
      candidates(
        group([
          [1, 1, 3, 0, 5001],
          [2, 1, -5, 0, 5001],
          [3, 1, 0, 4, 0],
        ]),
      ),
    )
    expect(m.byMarker.size).toBe(0)
  })

  it('gives the same match whatever floor would be picked: one match per scene', () => {
    const markers = group([
      [1, 1, 0, 0, 0],
      [2, 1, 0, 0, 5001],
      [3, 1, 50, 0, 5001],
      [4, 1, 100, 0, -1],
    ])
    const records = [record(0, 0), record(50, 1, { config: 2 }), record(100, 0, { config: 3 })]
    const { x, z } = chestPositions(records)
    const columns = matchChestColumns(x, z, candidates(markers))
    expect(chestMatchOf(columns)).toEqual(matchChests(records, candidates(markers)))
    expect([...columns.marker]).toEqual([1, 3, 4])
    expect([...columns.own]).toEqual([])
  })

  it('never reads the tier (the gadget level is not the reward tier)', () => {
    const m = matchChests([record(0, 0, { tier: 4 })], candidates(group([[1, 1, 0, 0]])))
    expect([...m.byMarker]).toEqual([[1, 0]])
  })

  it('with weights, gives a marker the chest more players saw, not a lone one on its spot', () => {
    const markers = candidates(group([[7, 1, 0, 0]]))
    // A chest one account saw at the marker's very spot, one three accounts saw 10 units off.
    const x = [0, 10]
    const z = [0, 0]
    const weighted = matchChestColumns(x, z, markers, [1, 3])
    expect([...weighted.marker]).toEqual([7])
    expect([...weighted.chest]).toEqual([1])
    expect([...weighted.own]).toEqual([0])
    // Without weights the nearest takes it (the account's own chests).
    expect([...matchChestColumns(x, z, markers).chest]).toEqual([0])
  })

  it('with weights, lets distance break a tie of weight', () => {
    const markers = candidates(group([[7, 1, 0, 0]]))
    const near = matchChestColumns([10, 2], [0, 0], markers, [2, 2])
    expect([...near.chest]).toEqual([1])
    expect([...near.own]).toEqual([0])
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

describe('the second, far matching pass', () => {
  // Seed kinds: 1 Common, 3 Precious, 5 Remarkable, 9 a puzzle.
  const kinds: Pick<MarkerKind, 'id' | 'group' | 'ref' | 'tier'>[] = [
    { id: 1, group: 'chests', ref: 'chest.common', tier: 1 },
    { id: 3, group: 'chests', ref: 'chest.precious', tier: 3 },
    { id: 5, group: 'chests', ref: 'chest.remarkable' },
    { id: 6, group: 'chests', ref: 'chest.shrine-of-depths' },
    { id: 9, group: 'puzzles', ref: 'puzzle.elemental-monument' },
  ]
  const looks = chestKindLooks(kinds)
  const withLooks = (...groups: MarkerGroup[]) => chestCandidates(groups, looks)
  // Model level 4 on an ordinary gadget is a Precious Chest (chestLook).
  const precious = (x: number, z: number, over: Partial<ChestRecord> = {}) =>
    record(x, z, { tier: 4, ...over })

  it('reads the seed kinds as looks', () => {
    expect([...looks]).toEqual([
      [1, 1],
      [3, 3],
      [5, REMARKABLE_LOOK],
    ])
    expect(CHEST_MATCH_FAR).toBe(60)
  })

  it('gives a far chest the free marker of its look when they are mutual nearest', () => {
    const m = matchChests([precious(0, 0)], withLooks(group([[7, 3, 52, 0]])))
    expect([...m.byMarker]).toEqual([[7, 0]])
    expect(m.own).toEqual([])
  })

  it('never reaches past CHEST_MATCH_FAR', () => {
    const m = matchChests([precious(0, 0)], withLooks(group([[7, 3, CHEST_MATCH_FAR + 0.5, 0]])))
    expect(m.byMarker.size).toBe(0)
    expect(m.own).toEqual([0])
  })

  it('refuses a marker of another look, of no look, or a chest of unknown look', () => {
    // A Common chest 30 away from a Precious marker, a puzzle and a Shrine of Depths.
    const markers = withLooks(
      group([
        [7, 3, 30, 0],
        [8, 9, -30, 0],
        [9, 6, 0, 30],
      ]),
    )
    expect(matchChests([record(0, 0)], markers).byMarker.size).toBe(0)
    // No tier known (a list of bare positions): the pass skips it.
    expect(matchChests([{ x: 0, z: 0 }], withLooks(group([[7, 1, 30, 0]]))).byMarker.size).toBe(0)
  })

  it('only when the chest is the marker\u2019s nearest unmatched chest of that look', () => {
    // Marker at 50; chest A at 0, chest B at 90 (40 from it): B takes it, A stays own.
    const m = matchChests(
      [precious(0, 0), precious(90, 0, { config: 2 })],
      withLooks(group([[7, 3, 50, 0]])),
    )
    expect([...m.byMarker]).toEqual([[7, 1]])
    expect(m.own).toEqual([0])
    // A nearer chest of another look does not stand in the way.
    const n = matchChests(
      [precious(0, 0), record(30, 0, { config: 2 })],
      withLooks(group([[7, 3, 50, 0]])),
    )
    expect([...n.byMarker]).toEqual([[7, 0]])
  })

  it('takes the nearer of two candidate markers and leaves the other free', () => {
    const m = matchChests(
      [precious(0, 0)],
      withLooks(
        group([
          [7, 3, 40, 0],
          [8, 3, -50, 0],
        ]),
      ),
    )
    expect([...m.byMarker]).toEqual([[7, 0]])
    // Two far chests, two markers: each its own mutual nearest.
    const two = matchChests(
      [precious(0, 0), precious(100, 0, { config: 2 })],
      withLooks(
        group([
          [7, 3, 40, 0],
          [8, 3, 140, 0],
        ]),
      ),
    )
    expect([...two.byMarker].sort((a, b) => a[0] - b[0])).toEqual([
      [7, 0],
      [8, 1],
    ])
  })

  it('never takes a marker the first pass gave away', () => {
    // Chest A on the marker (first pass), chest B 40 off: B stays own.
    const m = matchChests(
      [precious(0, 0), precious(40, 0, { config: 2 })],
      withLooks(group([[7, 3, 1, 0]])),
    )
    expect([...m.byMarker]).toEqual([[7, 0]])
    expect(m.own).toEqual([1])
  })

  it('matches a Remarkable pool chest by its gadget, nothing else of the pool', () => {
    const rows: PoolChestRow[] = [
      ['1:1', 0, 0, 0, 3, 0, 70211150],
      ['1:2', 500, 0, 0, 3, 0, 70211012],
    ]
    const { x, z, seen, look } = poolPositions(rows)
    expect([...look]).toEqual([REMARKABLE_LOOK, 0])
    const markers = withLooks(
      group([
        [7, 5, 45, 0],
        [8, 1, 545, 0],
      ]),
    )
    const columns = matchChestColumns(x, z, markers, seen, look)
    expect([...columns.marker]).toEqual([7])
    expect([...columns.own]).toEqual([1])
  })

  it('leaves the first pass byte for byte the same on the existing layouts', () => {
    const layouts: [ChestRecord[], MarkerGroup][] = []
    const dense = [0, 8, 16, 24].map((x, i) => record(x, 0, { config: i + 1 }))
    layouts.push([
      dense,
      group([
        [1, 1, 1, 0],
        [2, 1, 9, 0],
        [3, 1, 17, 0],
        [4, 1, 23, 0],
      ]),
    ])
    const big: ChestRecord[] = []
    const points: [number, number, number, number][] = []
    for (let i = 0; i < 12_000; i++) {
      const x = (i % 120) * 40
      const z = Math.floor(i / 120) * 40
      big.push(record(x, z, { config: i + 1 }))
      if (i % 3 === 0) points.push([i + 1, 1, x + 1, z])
    }
    layouts.push([big, group(points)])
    layouts.push([
      [record(0, 0), record(50, 1, { config: 2 }), record(100, 0, { config: 3 })],
      group([
        [1, 1, 0, 0, 0],
        [2, 1, 0, 0, 5001],
        [3, 1, 50, 0, 5001],
        [4, 1, 100, 0, -1],
      ]),
    ])
    for (const [records, markers] of layouts) {
      const { x, z, look } = chestPositions(records)
      const before = matchChestColumns(x, z, candidates(markers))
      const after = matchChestColumns(x, z, withLooks(markers), undefined, look)
      expect(after).toEqual(before)
    }
    // And weighted (the pool).
    const before = matchChestColumns([0, 10], [0, 0], candidates(group([[7, 1, 0, 0]])), [1, 3])
    const after = matchChestColumns(
      [0, 10],
      [0, 0],
      withLooks(group([[7, 1, 0, 0]])),
      [1, 3],
      [1, 1],
    )
    expect(after).toEqual(before)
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

  it('names an own chest as the game does, not by its model level', () => {
    // An older level-4 model is a Precious Chest (the user's Dadaupa Gorge chest), level 5 Luxurious.
    expect(chestLook({ tier: 4, gadget: 70211121 })).toBe(3)
    expect(chestLook({ tier: 5, gadget: 70211031 })).toBe(4)
    expect(chestLook({ tier: 4, gadget: 70211150 })).toBe(REMARKABLE_LOOK)
    // The 7.0 models: level 4 is Luxurious or Remarkable, level 3 Precious.
    expect(chestLook({ tier: 4, gadget: 73174104 })).toBe(4)
    expect(chestLook({ tier: 4, gadget: 73174106 })).toBe(REMARKABLE_LOOK)
    expect(chestLook({ tier: 3, gadget: 73174102 })).toBe(3)
    // No gadget id sent: the older models' rule.
    expect(chestLook({ tier: 4, gadget: 0 })).toBe(3)
    expect(chestLook({ tier: 1, gadget: 0 })).toBe(1)
  })

  it('draws own chests at their spot with the kind of their look', () => {
    const tiered: MarkerKind[] = [1, 2, 3, 4].map((tier) => ({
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
    const { tier: _tier, ...plain } = tiered[0]!
    const seed: MarkerKind[] = [...tiered, { ...plain, id: 9, ref: 'chest.remarkable' }]
    const { kinds, seedOf } = ownChestKinds({ kinds: seed })
    expect(kinds.map((k) => [k.id, k.tier])).toEqual([
      [OWN_KIND_BASE + 1, 1],
      [OWN_KIND_BASE + 2, 2],
      [OWN_KIND_BASE + 3, 3],
      [OWN_KIND_BASE + 4, 4],
      [OWN_KIND_BASE + 5, undefined],
    ])
    expect(seedOf.get(OWN_KIND_BASE + 5)?.id).toBe(9)
    expect(kinds.every((k) => k.ref.startsWith('chest.'))).toBe(true)
    const own = [record(5, 6, { tier: 5 }), record(7, 8, { tier: 2 })]
    const g = ownChestGroup(own, [0, 1], kinds)
    expect([...g.n]).toEqual([OWN_CHEST_BASE, OWN_CHEST_BASE + 1])
    expect([...g.kind]).toEqual([OWN_KIND_BASE + 4, OWN_KIND_BASE + 2])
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

  it('reads the store unreadable when one scene cannot be decoded, never as a scene without chests', async () => {
    const decode = async (bytes: Uint8Array) => decodeChestScene(toBase64(bytes))
    const between = async () => true
    const good = toBase64(encodeChestStore([record(1, 2)]))
    const empty = toBase64(encodeChestStore([]))
    const ok = await readChestScenes({ '3': { data: good }, '5': { data: empty } }, decode, between)
    expect(ok!.readable).toBe(true)
    expect([...ok!.scenes.keys()]).toEqual([3])
    // A newer format (an unknown first byte) and text that is not base64.
    const newer = toBase64(new Uint8Array([250, 1, 2, 3]))
    for (const bad of [newer, '%%%']) {
      const read = await readChestScenes(
        { '3': { data: good }, '7': { data: bad } },
        decode,
        between,
      )
      expect(read!.readable).toBe(false)
      expect([...read!.scenes.keys()]).toEqual([3])
    }
    // Stopped between scenes (a newer read began): nothing.
    expect(await readChestScenes({ '3': { data: good } }, decode, async () => false)).toBeNull()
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

  it('never says "Your Capture saw it" for a hand "not opened"', () => {
    // Only ever reported opened, then "not opened" by hand: no Capture row.
    const reported = record(0, 0, {
      status: 'opened',
      seenAt: 0,
      closedAt: 0,
      openedAt: 1_796_000_000,
    })
    const closed = handChest(reported, false, 1_796_005_000)!
    const back = decodeChestScene(toBase64(encodeChestStore([closed])))!
    expect(chestFacts(back[0]!)).toEqual({ opened: false, seenAt: null, openedAt: null, drops: [] })
    // Seen by Capture before: that sighting's own time, not the hand change's.
    const seenFirst = handChest(
      handChest(record(0, 0), true, 1_796_001_000)!,
      false,
      1_796_009_000,
    )!
    expect(chestFacts(seenFirst).seenAt).toBe(1_796_000_000_000)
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
    expect(pick).toEqual({ ns: [1, 4, 6], skipped: 0, anyOn: true })
  })

  it('takes the whole map without a filter', () => {
    expect(bulkPick(file, new Set([1, 2]), null, new Set(), new Set()).ns).toEqual([
      1, 2, 3, 4, 5, 6,
    ])
  })

  it('leaves chests Capture saw still closed unmarked, and counts them', () => {
    const pick = bulkPick(file, new Set([1]), null, new Set(), new Set([2, 6]))
    expect(pick).toEqual({ ns: [1, 4, 5], skipped: 2, anyOn: true })
  })

  it('is empty when everything shown is found', () => {
    const pick = bulkPick(file, new Set([2]), null, new Set([3]), new Set())
    expect(pick).toEqual({ ns: [], skipped: 0, anyOn: true })
  })

  it('skips chests the store has closed by hand as well as by Capture', () => {
    const chests = [
      record(0, 0, { config: 1 }),
      // Reported opened, then "not opened" by hand.
      handChest(
        record(100, 0, { config: 2, status: 'opened', openedAt: 1_796_000_000 }),
        false,
        1_796_000_500,
      )!,
      record(200, 0, { config: 3, status: 'opened', openedAt: 1_796_000_000 }),
    ]
    const markers = group([
      [1, 1, 0, 0],
      [2, 1, 100, 0],
      [3, 1, 200, 0],
      [4, 1, 300, 0],
    ])
    const match = matchChests(chests, candidates(markers))
    const closed = closedByCapture(chests, match)
    expect([...closed].sort()).toEqual([1, 2])
    const pick = bulkPick(markers, new Set([1]), null, shownFound(new Set(), chests, match), closed)
    expect(pick).toEqual({ ns: [4], skipped: 2, anyOn: true })
  })

  it("says why there is nothing to mark, and waits for the account's chests", () => {
    const off = bulkPick(file, new Set([9]), null, new Set(), new Set())
    expect(bulkBlock(off, false)).toBe('off')
    const marked = bulkPick(file, new Set([2]), null, new Set([3]), new Set())
    expect(bulkBlock(marked, false)).toBe('marked')
    const closed = bulkPick(file, new Set([2]), null, new Set(), new Set([3]))
    expect(bulkBlock(closed, false)).toBe('closed')
    const some = bulkPick(file, new Set([1]), null, new Set(), new Set())
    expect(bulkBlock(some, false)).toBeNull()
    expect(bulkBlock(some, true)).toBe('loading')
  })

  it('keeps the batch before sending, so a failure part way still has its Undo', async () => {
    const timers: MarkTimers = { now: () => 0, set: () => 1, clear: () => {} }
    const sent: { add: number[]; remove: number[] }[] = []
    let fail = true
    const queue = new MarkQueue(async (_scene, add, remove) => {
      // The first part goes through, the second fails.
      if (fail && sent.length === 1) throw new Error('offline')
      sent.push({ add, remove })
    }, timers)
    const batch = Array.from({ length: 6_000 }, (_, i) => i + 1)
    let kept: readonly number[] = []
    const result = await markBatch(
      () => batch,
      (b) => (kept = b),
      (b) => {
        queue.changeMany(3, b, true)
        return queue.flush()
      },
    )
    expect(result.ok).toBe(false)
    expect(kept).toEqual(batch)
    expect(sent).toHaveLength(1)
    // Undo: exactly that batch, the part sent and the part still queued.
    fail = false
    queue.changeMany(3, kept, false)
    expect(await queue.flush()).toBe(true)
    const removed = sent.slice(1).flatMap((r) => r.remove)
    expect(removed.sort((a, b) => a - b)).toEqual(batch)
    expect(sent.slice(1).flatMap((r) => r.add)).toEqual([])
    expect(queue.overlay(3, new Set()).size).toBe(0)
    // Nothing picked: nothing kept or sent.
    let called = false
    expect(
      await markBatch(
        () => [],
        () => (called = true),
        async () => (called = true),
      ),
    ).toEqual({ batch: [], ok: true })
    expect(called).toBe(false)
  })
})

describe('bulk mark as not found', () => {
  // Kinds 1 and 2 of one group; areas 10 and 20; marker 0-area points stay under a filter.
  const file = group([
    [1, 1, 0, 0, 0, 10],
    [2, 1, 0, 0, 0, 20],
    [3, 2, 0, 0, 0, 10],
    [4, 1, 0, 0, 0, 0],
    [5, 1, 0, 0, 0, 10],
    [6, 1, 0, 0, 0, 10],
  ])
  const NONE = new Set<number>()

  it('picks the hand-marked found markers of the kinds switched on, inside the filter', () => {
    const hand = new Set([1, 2, 3, 4, 5])
    const pick = bulkUnpick(file, new Set([1]), new Set([10]), hand, hand, NONE)
    expect(pick).toEqual({ ns: [1, 4, 5], skipped: 0, anyOn: true })
    expect(bulkUnpick(file, new Set([1, 2]), null, hand, hand, NONE).ns).toEqual([1, 2, 3, 4, 5])
  })

  it('leaves markers shown not found alone, even with a hand mark under them', () => {
    // 2 is hand-marked but an object (or a Capture sighting) keeps it unmarked.
    const pick = bulkUnpick(file, new Set([1]), null, new Set([1, 2]), new Set([1]), NONE)
    expect(pick).toEqual({ ns: [1], skipped: 0, anyOn: true })
  })

  it('keeps chests Capture recorded opened, and counts them', () => {
    const chests = [
      record(0, 0, { config: 1, status: 'opened', openedAt: 1_796_000_000 }),
      record(100, 0, { config: 2 }),
      record(200, 0, { config: 3, status: 'opened', openedAt: 1_796_000_000 }),
    ]
    const markers = group([
      [1, 1, 0, 0],
      [2, 1, 100, 0],
      [3, 1, 200, 0],
      [4, 1, 300, 0],
    ])
    const match = matchChests(chests, candidates(markers))
    const opened = openedInStore(chests, match)
    expect([...opened].sort()).toEqual([1, 3])
    // Hand marks on 2 (Capture saw it closed: shown not found), 3 (opened anyway) and 4.
    const hand = new Set([2, 3, 4])
    const shown = shownFound(hand, chests, match)
    const pick = bulkUnpick(markers, new Set([1]), null, hand, shown, opened)
    expect(pick).toEqual({ ns: [4], skipped: 2, anyOn: true })
    // Only Capture's openings left: nothing to do, and why.
    const rest = bulkUnpick(
      markers,
      new Set([1]),
      null,
      NONE,
      shownFound(NONE, chests, match),
      opened,
    )
    expect(bulkUnmarkBlock(rest, false)).toBe('opened')
  })

  it('says why there is nothing to unmark, and waits for the store', () => {
    expect(bulkUnmarkBlock(bulkUnpick(file, new Set([9]), null, NONE, NONE, NONE), false)).toBe(
      'off',
    )
    const none = bulkUnpick(file, new Set([1]), null, NONE, NONE, NONE)
    expect(bulkUnmarkBlock(none, false)).toBe('unmarked')
    const some = bulkUnpick(file, new Set([1]), null, new Set([1]), new Set([1]), NONE)
    expect(bulkUnmarkBlock(some, false)).toBeNull()
    expect(bulkUnmarkBlock(some, true)).toBe('loading')
  })

  /** A bulk offer over a changeable view, writing into `held` as the marks route would. */
  function offerOver(held: Set<number>, over: { canMark?: boolean; loading?: boolean } = {}) {
    const calls: { ns: number[]; on: boolean }[] = []
    const offer = bulkOffer({
      file,
      canMark: over.canMark ?? true,
      chests: false,
      capture: false,
      loading: () => !!over.loading,
      view: () => ({
        on: new Set([1, 2]),
        areas: null,
        hand: held,
        shown: held,
        closed: NONE,
        opened: NONE,
      }),
      setMany: async (ns, on) => {
        calls.push({ ns: [...ns], on })
        for (const n of ns) {
          if (on) held.add(n)
          else held.delete(n)
        }
        return true
      },
    })
    return { offer, calls }
  }

  it('offers both directions; Undo of "not found" marks the same batch found again', async () => {
    const held = new Set([1, 3, 5])
    const { offer, calls } = offerOver(held)
    expect(offer).not.toBeNull()
    expect(offer!.count).toBe(3)
    expect(offer!.unmark.count).toBe(3)
    expect(bulkDirection(offer!)).toBe('mark')
    let kept: readonly number[] = []
    const { batch, ok } = await markBatch(
      offer!.unmark.pick,
      (b) => (kept = b),
      (b) => offer!.unmark.run(b, () => {}),
    )
    expect(ok).toBe(true)
    expect(batch).toEqual([1, 3, 5])
    expect(kept).toEqual(batch)
    expect(held.size).toBe(0)
    expect(await offer!.unmark.undo(kept, () => {})).toBe(true)
    expect(calls).toEqual([
      { ns: [1, 3, 5], on: false },
      { ns: [1, 3, 5], on: true },
    ])
    expect([...held].sort()).toEqual([1, 3, 5])
  })

  it('opens on "not found" when everything shown is marked, and is off only with neither', () => {
    const all = offerOver(new Set([1, 2, 3, 4, 5, 6])).offer!
    expect(all.block).toBe('marked')
    expect(bulkDirection(all)).toBe('unmark')
    const loading = offerOver(new Set([1]), { loading: true }).offer!
    expect(bulkDirection(loading)).toBeNull()
    expect(loading.unmark.pick()).toEqual([])
    const off = bulkOffer({
      file,
      canMark: true,
      chests: false,
      capture: false,
      loading: () => false,
      view: () => ({ on: NONE, areas: null, hand: NONE, shown: NONE, closed: NONE, opened: NONE }),
      setMany: async () => true,
    })!
    expect(bulkDirection(off)).toBeNull()
  })

  it('gives read-only accounts (a viewer, staff Inspect) no bulk mark', () => {
    expect(offerOver(new Set([1]), { canMark: false }).offer).toBeNull()
  })

  it("works on a guest's marks (the emulated marks route): not found, then Undo", async () => {
    let state: unknown = { scenes: {} }
    const holder: StateHolder = {
      read: async <T>() => structuredClone(state) as T,
      change: async <T>(_rest: string, apply: (current: T) => T | Promise<T>) => {
        state = await apply(structuredClone(state) as T)
        return structuredClone(state) as T
      },
    }
    const marksOf = () => {
      const row = (state as { scenes: Record<string, { marks: string }> }).scenes['3']
      return decodeMarks(fromBase64(row!.marks) ?? new Uint8Array())
    }
    await demoMapMarks({ scene: 3, add: [1, 3, 5, 9] }, holder)
    const held = new Set(marksOf())
    const offer = bulkOffer({
      file,
      canMark: true,
      chests: false,
      capture: false,
      loading: () => false,
      view: () => ({
        on: new Set([1, 2]),
        areas: null,
        hand: held,
        shown: held,
        closed: NONE,
        opened: NONE,
      }),
      setMany: async (ns, on) => {
        await demoMapMarks({ scene: 3, ...(on ? { add: [...ns] } : { remove: [...ns] }) }, holder)
        return true
      },
    })!
    const batch = offer.unmark.pick()
    expect(batch).toEqual([1, 3, 5])
    await offer.unmark.run(batch, () => {})
    // Marker 9 is no marker of this group: untouched.
    expect(marksOf()).toEqual([9])
    await offer.unmark.undo(batch, () => {})
    expect(marksOf()).toEqual([1, 3, 5, 9])
  })
})

describe('own chests keep their identity', () => {
  const markers = group([[1, 1, 0, 0]])
  const a = record(500, 0, { group: 10, config: 1 })
  const b = record(900, 0, { group: 10, config: 2 })
  const c = record(1300, 0, { group: 11, config: 1 })

  it('finds the selected own chest again after a recompute moved its pin', () => {
    const before = [a, b, c]
    const m1 = matchChests(before, candidates(markers))
    // The card opened on b (the second own pin).
    const key = ownChestKeyOf(OWN_CHEST_BASE + 1, 3, before, m1)!
    expect(key).toEqual({ scene: 3, group: 10, config: 2 })
    // A reload: a new chest first in the store, b now the third own pin.
    const fresh = record(100, 0, { group: 9, config: 1 })
    const after = [fresh, a, b, c]
    const m2 = matchChests(after, candidates(markers))
    const found = findOwnChest(key, 3, after, m2)!
    expect(found.record).toBe(b)
    expect(found.n).toBe(OWN_CHEST_BASE + 2)
    // The old pin number now names another chest: never the card's.
    expect(ownChestKeyOf(OWN_CHEST_BASE + 1, 3, after, m2)).not.toEqual(key)
  })

  it('is gone when the chest left the store, became a marker or the map changed', () => {
    const m1 = matchChests([a, b], candidates(markers))
    const key = ownChestKeyOf(OWN_CHEST_BASE, 3, [a, b], m1)!
    expect(findOwnChest(key, 3, [b], matchChests([b], candidates(markers)))).toBeNull()
    const moved = group([[1, 1, 500, 0]])
    expect(findOwnChest(key, 3, [a, b], matchChests([a, b], candidates(moved)))).toBeNull()
    expect(findOwnChest(key, 4, [a, b], m1)).toBeNull()
    expect(ownChestKeyOf(7, 3, [a, b], m1)).toBeNull()
  })

  it('keeps the match for a hand change: the same chests at the same places', () => {
    const list = [a, b]
    const changed = [a, handChest(b, true, 1_796_001_000)!]
    expect(samePlaces(list, changed)).toBe(true)
    expect(samePlaces(list, [b, a])).toBe(false)
    expect(samePlaces(list, [a, { ...b, x: 901 }])).toBe(false)
    expect(samePlaces(list, [a])).toBe(false)
  })
})

describe('a failed hand change', () => {
  const before = record(0, 0)
  const shown = handChest(before, true, 1_796_001_000)!

  it('puts the record back only while nothing newer replaced it', () => {
    expect(afterFailedChange({ moved: false, readSince: false, held: shown, shown })).toBe(
      'restore',
    )
  })

  it('reads again when a newer read or change came meanwhile, or the store moved', () => {
    // A read landed (even with an equal record): never the old one over it.
    expect(afterFailedChange({ moved: false, readSince: true, held: shown, shown })).toBe('reread')
    const newer = { ...shown, at: shown.at + 5 }
    expect(afterFailedChange({ moved: false, readSince: false, held: newer, shown })).toBe('reread')
    expect(afterFailedChange({ moved: false, readSince: false, held: undefined, shown })).toBe(
      'reread',
    )
    expect(afterFailedChange({ moved: true, readSince: false, held: shown, shown })).toBe('reread')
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
