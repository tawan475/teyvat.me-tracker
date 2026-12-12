import { OFF_SWITCHES } from '@gdt/shared/off'
import { describe, expect, it } from 'vitest'
import { MAP_IDS, type PointState } from '../map-model'
import {
  areaCentres,
  areaExploration,
  areaLabels,
  areaPlaces,
  cachedLoad,
  entranceLines,
  EXPLORATION_SWITCH,
  filterLine,
  filterNames,
  filterOnMap,
  filterSet,
  floorChoices,
  floorTag,
  groupFound,
  hiddenByZoom,
  hideFoundBlock,
  keepInAreas,
  KIND_GROUP,
  kindsOn,
  MAP_SEA,
  MAP_SEA_FALLBACK,
  mapSea,
  MAX_ENTRANCE_LINES,
  menuGroups,
  parsePointId,
  parseLinkPlace,
  placeParts,
  pointLink,
  pointsInAreas,
  regionAreaLists,
  regionCards,
  regionCentre,
  regionExploration,
  regionFiltered,
  hideFoundByCategory,
  shownPoints,
  teyvatGroup,
  toggleAreas,
  railLabelSize,
} from '../map-page'
import { markerGroup } from '../map-markers'
import { markersNotFound } from '../map-marks'
import type {
  LayerFloor,
  LayerGroup,
  MapData,
  MapInfo,
  MapPoint,
  MapRegion,
  MapText,
} from '../map-types'

// Made-up data in the map section's shape.
const teyvat: MapInfo = {
  id: 'teyvat',
  scene: 3,
  rev: 'r1',
  tile: 512,
  maxZoom: 7,
  ppu: 2,
  xOrigin: 12288,
  zOrigin: 16384,
  width: 45056,
  height: 38912,
}
const chasm: MapInfo = { ...teyvat, id: 'chasm', scene: 6 }

const point = (over: Partial<MapPoint> & Pick<MapPoint, 'id'>): MapPoint => ({
  scene: 3,
  point: over.id % 100000,
  kind: 'waypoint',
  x: 0,
  y: 0,
  z: 0,
  area: 0,
  floor: 0,
  flags: 0,
  ...over,
})

const points: MapPoint[] = [
  point({ id: 300001, kind: 'domain', x: 10, z: 10, area: 1 }),
  point({ id: 300002, kind: 'statue', x: 20, z: 20, area: 1 }),
  point({ id: 300003, x: 100, z: 100, area: 2 }),
  point({ id: 300004, x: 150, z: 150, area: 2 }),
  point({ id: 300005, x: 900, z: 900 }),
  point({ id: 300006, x: 120, z: 130, floor: 801 }),
  point({ id: 600001, scene: 6, x: 0, z: 0 }),
]

const text: MapText = {
  maps: { teyvat: 'Teyvat' },
  regions: {},
  floors: { '801': 'Old Ruins: B1', '802': 'Old Ruins: B2', '811': 'Tower 2F' },
  points: {},
  labels: { waypoint: 'Teleport Waypoint', statue: 'Statue of The Seven', domain: 'Domain' },
}

describe('the menu', () => {
  it('counts each kind on the map, with what is unlocked when progress is known', () => {
    const states = new Map<number, PointState>([
      [300001, 'unlocked'],
      [300002, 'locked'],
      [300003, 'unlocked'],
      [300004, 'locked'],
      [300005, 'locked'],
      [300006, 'locked'],
    ])
    expect(menuGroups(teyvat, points, states)).toEqual([
      {
        id: 'teleports',
        kinds: [
          { kind: 'waypoint', total: 4, unlocked: 1 },
          { kind: 'statue', total: 1, unlocked: 0 },
          { kind: 'domain', total: 1, unlocked: 1 },
        ],
      },
    ])
  })

  it('gives totals only without progress, and leaves out kinds and groups with no point', () => {
    const unknown = new Map<number, PointState>(points.map((p) => [p.id, 'unknown']))
    expect(menuGroups(chasm, points, unknown)).toEqual([
      { id: 'teleports', kinds: [{ kind: 'waypoint', total: 1, unlocked: null }] },
    ])
    expect(menuGroups({ ...teyvat, scene: 99 }, points, unknown)).toEqual([])
  })

  it('puts every kind in a group', () => {
    expect(Object.keys(KIND_GROUP).sort()).toEqual(['domain', 'statue', 'waypoint'])
  })

  it('hides found points but keeps the selected one', () => {
    const states = new Map<number, PointState>([
      [300001, 'unlocked'],
      [300003, 'unlocked'],
    ])
    expect(shownPoints(points, states, [], null)).toBe(points)
    const ids = shownPoints(points, states, ['teleports'], 300003).map((p) => p.id)
    expect(ids).not.toContain(300001)
    expect(ids).toContain(300003)
    expect(ids).toHaveLength(points.length - 1)
  })

  it('hides found points only in the categories Hide found is on in', () => {
    const states = new Map<number, PointState>([[300001, 'unlocked']])
    // Chests hidden: unlocked waypoints stay.
    expect(shownPoints(points, states, ['chests'], null)).toBe(points)
    expect(shownPoints(points, states, ['chests', 'newGroup'], null)).toBe(points)
    expect(
      shownPoints(points, states, ['chests', 'teleports'], null).map((p) => p.id),
    ).not.toContain(300001)
  })

  it('hides found markers only in the categories Hide found is on in', () => {
    const chests = markerGroup(2, { n: Int32Array.from([1, 2]) })
    const oculi = markerGroup(2, { n: Int32Array.from([3, 4]) })
    const found = new Set([1, 3])
    const hide = (g: typeof chests) => markersNotFound(g, found, null)
    const entries = [
      { category: 'chests', group: chests },
      { category: 'oculi', group: oculi },
    ]
    const shown = hideFoundByCategory(entries, ['chests'], hide)
    expect(Array.from(shown[0]!.n)).toEqual([2])
    expect(shown[1]).toBe(oculi)
    // Hide found on only in another category: every marker group as it is.
    expect(hideFoundByCategory(entries, ['teleports'], hide)).toEqual([chests, oculi])
    // A found chest hidden while a found waypoint stays (the user's ask).
    const states = new Map<number, PointState>([[300001, 'unlocked']])
    expect(shownPoints(points, states, ['chests'], null).map((p) => p.id)).toContain(300001)
  })

  it('says when a kind that is on is hidden by the zoom', () => {
    expect(hiddenByZoom(['waypoint', 'statue'], 5)).toBe(true)
    expect(hiddenByZoom(['waypoint'], 3.5)).toBe(false)
    expect(hiddenByZoom(['statue', 'domain'], 6)).toBe(false)
    expect(hiddenByZoom([], 6)).toBe(false)
  })
})

describe('floors', () => {
  const group: LayerGroup = {
    id: 8,
    scene: 3,
    defaultFloor: 801,
    area: 2,
    x0: 50,
    z0: 50,
    x1: 200,
    z1: 200,
    floors: [801, 802],
  }
  const floors: LayerFloor[] = [
    { id: 801, group: 8, level: -1 },
    { id: 802, group: 8, level: -2 },
    { id: 811, group: 9, level: 2 },
    { id: 810, group: 9, level: 0 },
  ]

  it('lists the surface over the basements, highest first', () => {
    expect(floorChoices(group, floors, text)).toEqual([
      { floor: null, level: 0, name: '' },
      { floor: 801, level: -1, name: 'Old Ruins: B1' },
      { floor: 802, level: -2, name: 'Old Ruins: B2' },
    ])
  })

  it('puts upper floors and a level-0 floor above the surface', () => {
    const tower = { ...group, id: 9, floors: [810, 811] }
    expect(floorChoices(tower, floors, null).map((row) => row.floor)).toEqual([811, 810, null])
  })

  it('tags floors like the game (B1 below, 2F above)', () => {
    expect(floorTag(-1)).toEqual({ below: true, n: 1 })
    expect(floorTag(2)).toEqual({ below: false, n: 2 })
  })

  it('draws entrance lines from the nearest surface waypoints inside the group', () => {
    const lines = entranceLines(points[5], points, [group], floors)
    // 300003 (100,100) and 300004 (150,150) are inside; 300005 is outside, 300001/2 aren't waypoints.
    expect(lines).toEqual([
      { x0: 100, z0: 100, x1: 120, z1: 130 },
      { x0: 150, z0: 150, x1: 120, z1: 130 },
    ])
  })

  it('caps the lines, and draws none for a surface point or a group without bounds', () => {
    const many = Array.from({ length: 6 }, (_, i) => point({ id: 300100 + i, x: 60 + i, z: 60 }))
    expect(entranceLines(points[5], [...points, ...many], [group], floors)).toHaveLength(
      MAX_ENTRANCE_LINES,
    )
    expect(entranceLines(points[2], points, [group], floors)).toEqual([])
    const bare = { ...group, x0: 0, z0: 0, x1: 0, z1: 0 }
    expect(entranceLines(points[5], points, [bare], floors)).toEqual([])
    expect(entranceLines(null, points, [group], floors)).toEqual([])
  })
})

describe('links', () => {
  it('names the map and the point', () => {
    expect(pointLink('https://teyvat.me', teyvat, 300001)).toBe(
      'https://teyvat.me/map?m=teyvat&p=300001',
    )
  })

  it('reads only a point id from ?p=', () => {
    expect(parsePointId('300001')).toBe(300001)
    expect(parsePointId(['300001'])).toBe(300001)
    expect(parsePointId('0')).toBeNull()
    expect(parsePointId('3:1')).toBeNull()
    expect(parsePointId(undefined)).toBeNull()
    expect(parsePointId('99999999999999')).toBeNull()
    // A keyed pin's id (a Capture chest's or an object pin's, 1.21.20).
    expect(parsePointId('1133002011000007')).toBe(1133002011000007)
    expect(parsePointId('2133002011000007')).toBe(2133002011000007)
    expect(parsePointId('1133002011000000')).toBeNull()
    expect(parsePointId('3133002011000007')).toBeNull()
  })

  it('links a keyed pin with its place, and reads the place back', () => {
    expect(pointLink('https://teyvat.me', teyvat, 1133002011000007, { x: 12.6, z: -40.2 })).toBe(
      'https://teyvat.me/map?m=teyvat&p=1133002011000007&at=13,-40',
    )
    expect(parseLinkPlace('13,-40')).toEqual({ x: 13, z: -40 })
    expect(parseLinkPlace(['5,6'])).toEqual({ x: 5, z: 6 })
    expect(parseLinkPlace('1.5,2')).toBeNull()
    expect(parseLinkPlace(undefined)).toBeNull()
  })
})

describe('the place line', () => {
  const places = areaPlaces(
    [
      { id: 11, area1: 1, level: 1, city: 1 },
      { id: 12, area1: 2, level: 1, city: 1 },
      { id: 13, area1: 2, level: 2, city: 1 },
      { id: 14, area1: 7, level: 1, city: 0 },
    ],
    (id) => ({ 11: 'Galesong Hill', 12: 'Starfell Valley', 14: '' })[id] ?? '',
    (id) => (id === 1 ? 'Mondstadt' : ''),
  )

  it('reads level-1 areas with their region', () => {
    expect(places.get(1)).toEqual({ area: 'Galesong Hill', region: 'Mondstadt' })
    expect(places.get(2)).toEqual({ area: 'Starfell Valley', region: 'Mondstadt' })
    expect(places.get(7)).toEqual({ area: '', region: '' })
  })

  it('is area · region, the floor first, the map when nothing is known', () => {
    expect(placeParts(points[0]!, 'Teyvat', places, text)).toEqual(['Galesong Hill', 'Mondstadt'])
    expect(placeParts({ ...points[5]!, area: 2 }, 'Teyvat', places, text)).toEqual([
      'Old Ruins: B1',
      'Starfell Valley',
      'Mondstadt',
    ])
    expect(placeParts(points[4]!, 'Teyvat', places, text)).toEqual(['Teyvat'])
    expect(placeParts(points[4]!, 'Teyvat', null, null)).toEqual(['Teyvat'])
  })
})

describe('the zoom hint', () => {
  it('shows past level 6 for any kind that is on (D37)', () => {
    expect(hiddenByZoom(['statue', 'domain'], 6)).toBe(false)
    expect(hiddenByZoom(['statue', 'domain'], 6.5)).toBe(true)
    expect(hiddenByZoom([], 9)).toBe(false)
  })
})

describe('Hide found hint (L4)', () => {
  it('names what stops it per state', () => {
    expect(hideFoundBlock(null, false)).toBe('signIn')
    expect(hideFoundBlock({ latest: null }, false)).toBe('capture')
    expect(hideFoundBlock({ latest: {} }, false)).toBe('capture')
    expect(hideFoundBlock({ latest: { off: ['gi_tasks'] } }, false)).toBe('capture')
    expect(hideFoundBlock({ latest: { off: [EXPLORATION_SWITCH] } }, false)).toBe('notShared')
  })

  it('has no hint while the progress is known', () => {
    expect(hideFoundBlock(null, true)).toBeNull()
    expect(hideFoundBlock({ latest: { off: [EXPLORATION_SWITCH] } }, true)).toBeNull()
  })

  it("uses Capture's own switch name", () => {
    expect((OFF_SWITCHES as readonly string[]).includes(EXPLORATION_SWITCH)).toBe(true)
  })
})

describe('cached loads (M1)', () => {
  it('shares one promise per key', async () => {
    let calls = 0
    const load = cachedLoad(async (key: string) => `${key}${++calls}`)
    const a = load('x')
    expect(load('x')).toBe(a)
    expect(await a).toBe('x1')
    expect(await load('y')).toBe('y2')
    expect(calls).toBe(2)
  })

  it('drops a failed load, so trying again fetches again', async () => {
    let calls = 0
    const load = cachedLoad(async (key: string) => {
      calls++
      if (calls === 1) throw new Error('Tile index 503')
      return key
    })
    const first = load('teyvat')
    await expect(first).rejects.toThrow('Tile index 503')
    const again = load('teyvat')
    expect(again).not.toBe(first)
    expect(await again).toBe('teyvat')
    expect(calls).toBe(2)
    // The good one stays.
    expect(load('teyvat')).toBe(again)
  })

  it('never drops a newer load for an older failure', async () => {
    let fail!: (e: Error) => void
    let calls = 0
    const load = cachedLoad(
      (key: string) =>
        new Promise<string>((resolve, reject) => {
          calls++
          if (calls === 1) fail = reject
          else resolve(key)
        }),
    )
    const first = load('k')
    fail(new Error('down'))
    await expect(first).rejects.toThrow('down')
    const second = load('k')
    await second
    expect(load('k')).toBe(second)
  })
})

// ---- T4: the rail's counts, the region panel, exploration per region ----------------------

describe('the rail and its flyout', () => {
  const states = new Map<number, PointState>([
    [300001, 'unlocked'],
    [300003, 'locked'],
  ])
  it('counts kinds on and a group found total', () => {
    const [group] = menuGroups(teyvat, points, states)
    expect(kindsOn(group!, ['waypoint', 'domain'])).toBe(2)
    expect(groupFound(group!)).toEqual({ have: 1, total: 6 })
    expect(groupFound(menuGroups(teyvat, points, new Map())[0]!)).toBeNull()
  })
  it('narrows the counts to a set of areas', () => {
    expect(pointsInAreas(points, null)).toBe(points)
    const [group] = menuGroups(teyvat, pointsInAreas(points, new Set([1])), states)
    expect(group!.kinds.map((k) => [k.kind, k.total])).toEqual([
      ['statue', 1],
      ['domain', 1],
    ])
  })
})

describe('regions', () => {
  const region = (over: Partial<MapRegion> & Pick<MapRegion, 'id'>): MapRegion => ({
    group: 10,
    sort: 100,
    scenes: [3],
    x: 0,
    z: 0,
    point: 0,
    ...over,
  })
  const regions: MapRegion[] = [
    region({ id: 5, point: 3 }),
    region({ id: 4, x: 11, z: 12 }),
    region({ id: 9, group: 20, sort: 70, scenes: [6], point: 1 }),
    region({ id: 30, group: 20, sort: 70, scenes: [99], x: 1, z: 1 }),
    region({ id: 31, sort: 90, point: 0 }),
  ]
  const data: MapData = { maps: [teyvat, chasm], points, regions, groups: [], floors: [] }
  const text = {
    regions: { '4': 'Mondstadt', '5': 'Liyue', '9': 'The Chasm' },
    maps: {},
  } as unknown as MapText

  it('finds the Teyvat group from the data', () => {
    expect(teyvatGroup(data)).toBe(10)
    expect(teyvatGroup({ maps: [chasm], regions })).toBeNull()
  })

  it('centres on the game spot, else the waypoint', () => {
    const byId = new Map(points.map((p) => [p.id, p]))
    expect(regionCentre(regions[1]!, byId)).toEqual({ x: 11, z: 12 })
    expect(regionCentre(regions[0]!, byId)).toEqual({ x: 100, z: 100 })
    expect(regionCentre(regions[4]!, byId)).toBeNull()
  })

  it('lists Teyvat and the other maps in the game order, without unplaceable regions', () => {
    const lists = regionCards(data, text, new Map([[5, 42.5]]))
    expect(lists.teyvat.map((c) => [c.id, c.name, c.percent])).toEqual([
      [4, 'Mondstadt', null],
      [5, 'Liyue', 42.5],
    ])
    expect(lists.other.map((c) => [c.id, c.mapId])).toEqual([[9, 'chasm']])
  })

  it('takes exploration from the centre area city, on the region scenes only', () => {
    const rows = [
      { scene: 3, area1: 1, level: 1, city: 1, exploreTotal: 200 },
      { scene: 3, area1: 2, level: 1, city: 2, exploreTotal: 100 },
      { scene: 3, area1: 7, level: 1, city: 2, exploreTotal: 0 },
      { scene: 6, area1: 3, level: 1, city: 2, exploreTotal: 50 },
      { scene: 3, area1: 2, level: 2, city: 9, exploreTotal: 1 },
    ]
    const chasmPoints = [...points.slice(0, 6), point({ id: 600001, scene: 6, area: 3 })]
    const got = regionExploration(regions, chasmPoints, rows, { '1': 50, '2': 120, '3': 10 })
    // Liyue (waypoint 300003, area 2 → city 2): area 2 capped at 100; area 7 has no total; the
    // Chasm's area 3 is on another scene.
    expect(got.get(5)).toBe(100)
    // Mondstadt (no waypoint: the nearest surface point is 300001/300002, area 1 → city 1).
    expect(got.get(4)).toBe(25)
    expect(got.get(9)).toBe(20)
    // Nowhere known: no figure, not 0.
    expect(got.get(30)).toBeNull()
    expect(regionExploration(regions, points, rows, null).size).toBe(0)
  })
})

describe('area names on the map (R1)', () => {
  const surface = [
    point({ id: 300101, x: 0, z: 0, area: 4 }),
    point({ id: 300102, x: 30, z: 60, area: 4 }),
    point({ id: 300103, x: 90, z: 9, area: 4 }),
    point({ id: 300104, x: 500, z: 500, area: 4, floor: 801 }),
    point({ id: 600101, scene: 6, x: 7, z: 7, area: 4 }),
    point({ id: 300105, x: 1, z: 1 }),
    point({ id: 300106, x: 200, z: 300, area: 5 }),
  ]

  it('centres an area on the mean of its surface points on the scene', () => {
    const got = areaCentres(surface, 3)
    // The floor point, the other scene's and the point with no area stay out.
    expect(got.get(4)).toEqual({ x: 40, z: 23 })
    expect(got.get(5)).toEqual({ x: 200, z: 300 })
    expect([...got.keys()]).toEqual([4, 5])
    expect(areaCentres(surface, 6).get(4)).toEqual({ x: 7, z: 7 })
    expect(areaCentres(surface, 99).size).toBe(0)
  })

  it("takes each area's % the World page's way, none when unknown", () => {
    const rows = [
      { scene: 3, area1: 4, level: 1, city: 1, exploreTotal: 300 },
      { scene: 3, area1: 5, level: 1, city: 1, exploreTotal: 0 },
      { scene: 3, area1: 6, level: 1, city: 1, exploreTotal: 50 },
      { scene: 3, area1: 4, level: 2, city: 1, exploreTotal: 1 },
    ]
    const got = areaExploration(rows, { '4': 100, '5': 10 })
    // 100 / 300 floored to 0.1; area 5 has no total; area 6 is not in the capture.
    expect([...got]).toEqual([[4, 33.3]])
    expect(areaExploration(rows, null).size).toBe(0)
  })

  it('labels named areas with points, the % only when known', () => {
    const names: Record<number, string> = { 4: 'Starfell Valley' }
    const got = areaLabels(
      surface,
      3,
      (a) => names[a] ?? '',
      new Map([[4, 87.5]]),
      (n) => `${n}%`,
    )
    expect(got).toEqual([{ area: 4, x: 40, z: 23, name: 'Starfell Valley', percent: '87.5%' }])
    const plain = areaLabels(surface, 3, (a) => names[a] ?? '', new Map(), String)
    expect(plain[0]!.percent).toBeNull()
  })

  it('orders the names: the filter first, then more points, then area id', () => {
    const many = [
      point({ id: 300201, x: 0, z: 0, area: 7 }),
      point({ id: 300202, x: 0, z: 0, area: 9 }),
      point({ id: 300203, x: 0, z: 0, area: 9 }),
      point({ id: 300204, x: 0, z: 0, area: 8 }),
      point({ id: 300205, x: 0, z: 0, area: 6 }),
    ]
    const order = (first: ReadonlySet<number> | null = null) =>
      areaLabels(many, 3, (a) => `A${a}`, new Map(), String, first).map((l) => l.area)
    expect(order()).toEqual([9, 6, 7, 8])
    expect(order()).toEqual(order())
    expect(order(new Set([8, 7]))).toEqual([7, 8, 9, 6])
  })
})

describe('the region filter (R1)', () => {
  const region = (over: Partial<MapRegion> & Pick<MapRegion, 'id'>): MapRegion => ({
    group: 10,
    sort: 100,
    scenes: [3],
    x: 0,
    z: 0,
    point: 0,
    ...over,
  })
  // Mondstadt (waypoint 300003 in area 2, city 2) and Liyue (its spot nearest area 1, city 1).
  const regions = [region({ id: 4, point: 3 }), region({ id: 5, x: 11, z: 12 })]
  const rows = [
    { scene: 3, area1: 1, level: 1, city: 1, exploreTotal: 10 },
    { scene: 3, area1: 2, level: 1, city: 2, exploreTotal: 10 },
    { scene: 3, area1: 8, level: 1, city: 2, exploreTotal: 10 },
    { scene: 6, area1: 9, level: 1, city: 2, exploreTotal: 10 },
    { scene: 3, area1: 2, level: 2, city: 7, exploreTotal: 10 },
  ]

  it("gives a region its city's areas on its own scenes", () => {
    const got = regionAreaLists(regions, points, rows)
    expect(got.get(4)).toEqual([2, 8])
    expect(got.get(5)).toEqual([1])
    // A region on a scene without areas gets none.
    expect(regionAreaLists([region({ id: 6, scenes: [99] })], points, rows).get(6)).toEqual([])
  })

  it('toggles a region or an area, mixed, in the order picked', () => {
    let list = toggleAreas([], [2, 8]) // Mondstadt
    expect(list).toEqual([2, 8])
    list = toggleAreas(list, [1]) // an area of Liyue
    expect(list).toEqual([2, 8, 1])
    list = toggleAreas(list, [8]) // one of Mondstadt's areas out
    expect(list).toEqual([2, 1])
    list = toggleAreas(list, [2, 8]) // Mondstadt again: its missing area goes back in, at the end
    expect(list).toEqual([2, 1, 8])
    list = toggleAreas(list, [2, 8]) // and out
    expect(list).toEqual([1])
    expect(toggleAreas(list, [])).toEqual([1])
  })

  it('rings a region only while all its areas are in', () => {
    expect(regionFiltered([2, 8], new Set([2, 8, 1]))).toBe(true)
    expect(regionFiltered([2, 8], new Set([2]))).toBe(false)
    expect(regionFiltered([], new Set([2]))).toBe(false)
    expect(filterSet([])).toBeNull()
    expect([...filterSet([2, 8])!]).toEqual([2, 8])
  })

  it('names regions whole and the rest by area, in the order picked', () => {
    const named = [
      { id: 4, name: 'Mondstadt', areas: [2, 8] },
      { id: 5, name: 'Liyue', areas: [1] },
    ]
    const areaName = (a: number) =>
      ({ 1: 'Bishui Plain', 2: 'Starfell Valley', 8: 'Dragonspine' })[a] ?? ''
    expect(filterNames([1, 2, 8], named, areaName)).toEqual(['Liyue', 'Mondstadt'])
    expect(filterNames([8, 1], named, areaName)).toEqual(['Dragonspine', 'Liyue'])
    // An area without a name is left out.
    expect(filterNames([77, 2], named, areaName)).toEqual(['Starfell Valley'])
    expect(filterLine(['A', 'B', 'C', 'D', 'E'])).toEqual({ names: ['A', 'B', 'C'], more: 2 })
    expect(filterLine(['A', 'B'])).toEqual({ names: ['A', 'B'], more: 0 })
  })

  it('counts and draws only inside the filter, the selected point always', () => {
    const held = filterSet([2])
    const inside = pointsInAreas(points, held)
    expect(inside.map((p) => p.id)).toEqual([300003, 300004])
    const groups = menuGroups(teyvat, inside, new Map<number, PointState>([[300003, 'unlocked']]))
    expect(groups[0]!.kinds).toEqual([{ kind: 'waypoint', total: 2, unlocked: 1 }])
    expect(keepInAreas(points, held, 300001).map((p) => p.id)).toEqual([300001, 300003, 300004])
    expect(keepInAreas(points, null, null)).toBe(points)
  })

  it("never lets another map's areas hide anything here (D37)", () => {
    // Area 9 is only on scene 6, areas 1 and 2 on scene 3.
    const both = [...points, point({ id: 600002, scene: 6, x: 5, z: 5, area: 9 })]
    expect(filterOnMap([9, 2], both, teyvat.scene)).toEqual([2])
    expect(filterOnMap([9, 2], both, chasm.scene)).toEqual([9])
    expect(filterOnMap([2, 1], both, teyvat.scene)).toEqual([2, 1])
    // None on this map: the filter is off here, the map shows everything.
    const here = filterSet(filterOnMap([9], both, teyvat.scene))
    expect(here).toBeNull()
    expect(keepInAreas(both, here, null)).toBe(both)
    expect(filterOnMap([], both, teyvat.scene)).toEqual([])
  })
})

describe('the sea around the tiles', () => {
  it('has a colour for every phase-1 map', () => {
    for (const id of MAP_IDS) {
      expect(Object.hasOwn(MAP_SEA, id), id).toBe(true)
      expect(mapSea(id)).toMatch(/^#[0-9a-f]{6}$/)
    }
  })

  it('falls back to the old ground for a map it does not know', () => {
    expect(mapSea('no-such-map')).toBe(MAP_SEA_FALLBACK)
    expect(mapSea('toString')).toBe(MAP_SEA_FALLBACK)
    expect(mapSea('frost-moon')).toBe('#000000')
  })
})

describe('the rail labels', () => {
  it('sets a label smaller by its longest word, never breaking inside one', () => {
    expect(railLabelSize('Chests')).toBe('normal')
    expect(railLabelSize('Teleporte')).toBe('normal')
    expect(railLabelSize('Wildtiere')).toBe('normal')
    expect(railLabelSize('Materialien')).toBe('small')
    expect(railLabelSize('Teleportieren')).toBe('smaller')
    expect(railLabelSize('Besonderheiten')).toBe('smaller')
    expect(railLabelSize('Коллекционное')).toBe('smaller')
    expect(railLabelSize('Древесина')).toBe('normal')
    // Words split at spaces and hyphens (soft ones too): each part is a word.
    expect(railLabelSize('Pontos de Referência')).toBe('small')
    expect(railLabelSize('Quebra-Cabeças')).toBe('normal')
    expect(railLabelSize('Sammel\u00adobjekte')).toBe('normal')
    expect(railLabelSize('')).toBe('normal')
  })
})
