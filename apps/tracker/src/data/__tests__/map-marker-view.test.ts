import { describe, expect, it } from 'vitest'
import {
  defaultMarkerKinds,
  filterKindRows,
  findLoadedMarker,
  findMarker,
  findMarkerOnMap,
  groupCounts,
  groupsToLoad,
  linkStillWanted,
  markerBadge,
  markerFloor,
  floorAfterPick,
  markerFloorToShow,
  pointBadge,
  undergroundMarkers,
  markerKindRows,
  markerKindsOn,
  markerRailGroups,
  markersInAreas,
  tierRows,
} from '../map-marker-view'
import {
  markerGroup,
  markerOnFloor,
  markerNumberBound,
  parseMarkerIndex,
  parseMarkerKinds,
  parseMarkerNames,
  parseMarkerPoints,
  type MarkerGroup,
  type MarkerKinds,
} from '../map-markers'
import {
  MAP_VIEW_FORMAT,
  MAP_CATEGORIES,
  mapViewToSave,
  normalizeMapViewSettings,
  upgradeMapView,
} from '../map-model'
import { placeLine } from '../map-page'
// The contract's fixture (T1's copy).
import indexText from './fixtures/markers/index.json?raw'
import kindsText from './fixtures/markers/00000001/kinds.json?raw'
import namesEnText from './fixtures/markers/00000001/names-en.json?raw'
import chestsText from './fixtures/markers/00000001/teyvat/chests.json?raw'
import enemiesText from './fixtures/markers/00000001/teyvat/enemies.json?raw'

const index = parseMarkerIndex(JSON.parse(indexText))!
const kinds = parseMarkerKinds(JSON.parse(kindsText))!
const names = parseMarkerNames(JSON.parse(namesEnText))!
const chests = parseMarkerPoints(JSON.parse(chestsText), kinds)!
const enemies = parseMarkerPoints(JSON.parse(enemiesText), kinds)!

/** A made-up kinds table like the live one: tiers, Remarkable, oculi, a kind with no icon. */
const live: MarkerKinds = parseMarkerKinds({
  v: 1,
  groups: ['chests', 'puzzles', 'oculi', 'enemies', 'other'],
  kinds: [
    { id: 1, group: 'chests', ref: 'chest.common', icon: 'C', host: 'g', tier: 1, n: 9 },
    { id: 2, group: 'chests', ref: 'chest.exquisite', icon: 'C', host: 'g', tier: 2, n: 8 },
    { id: 3, group: 'chests', ref: 'chest.precious', icon: 'C', host: 'g', tier: 3, n: 7 },
    { id: 4, group: 'chests', ref: 'chest.luxurious', icon: 'C', host: 'g', tier: 4, n: 6 },
    { id: 5, group: 'chests', ref: 'chest.remarkable', icon: 'C', host: 'g', n: 5 },
    { id: 6, group: 'chests', ref: 'chest.shrine-of-depths', icon: 'C', host: 'g', n: 4 },
    { id: 7, group: 'puzzles', ref: 'puzzle.seelie', icon: 'C', host: 'g', n: 3 },
    { id: 40, group: 'oculi', ref: 'Anemoculus', icon: 'O1', n: 66 },
    { id: 41, group: 'oculi', ref: 'Geoculus', icon: 'O2', n: 131 },
    { id: 90, group: 'enemies', ref: 'enemy.1', icon: 'E1', round: true, n: 3 },
    { id: 91, group: 'enemies', ref: 'enemy.2', icon: 'E2', round: true, n: 30 },
    { id: 99, group: 'other', ref: 'other.thing', n: 50 },
  ],
})!

function group(rows: number[][]): MarkerGroup {
  return parseMarkerPoints({ v: 1, points: rows.flat() }, live)!
}

describe('the default marker kinds', () => {
  it('are the tiered chests, Remarkable and every oculus, read from the kinds', () => {
    expect(defaultMarkerKinds(live)).toEqual([1, 2, 3, 4, 5, 40, 41])
    // The contract fixture: two tiered chests and Remarkable, no oculi.
    expect(defaultMarkerKinds(kinds)).toEqual([1, 4, 5])
  })
})

describe('the saved view (v)', () => {
  it('reads marker kinds out of `kinds` as m<id>, each once, known or not', () => {
    const read = normalizeMapViewSettings({
      map: 'teyvat',
      kinds: ['waypoint', 'm4', 'm1', 'm4', 'm0', 'm70000', 'mx', 'chest', 'm65535'],
      hideFound: false,
    })
    expect(read.kinds).toEqual(['waypoint'])
    expect(read.markers).toEqual([4, 1, 65535])
    expect(read.v).toBe(0)
    expect(normalizeMapViewSettings({ v: 2 }).v).toBe(2)
    expect(normalizeMapViewSettings({ v: '2' }).v).toBe(0)
    expect(normalizeMapViewSettings({ v: 1.5 }).v).toBe(0)
  })

  it('adds the defaults once, while the upgrade is not remembered, and saves it as v: 2', () => {
    const old = normalizeMapViewSettings({
      map: 'chasm',
      kinds: ['statue', 'm7'],
      hideFound: true,
    })
    const next = upgradeMapView(old, defaultMarkerKinds(live), 0)!
    expect(next.markers).toEqual([7, 1, 2, 3, 4, 5, 40, 41])
    expect(next.v).toBe(MAP_VIEW_FORMAT)
    expect(next.kinds).toEqual(['statue'])
    const saved = mapViewToSave(next, { map: 'chasm', kinds: ['statue', 'm7'], hideFound: true })
    expect(saved).toEqual({
      map: 'chasm',
      kinds: ['statue', 'm7', 'm1', 'm2', 'm3', 'm4', 'm5', 'm40', 'm41'],
      hideFound: true,
      hideFoundIn: [...MAP_CATEGORIES],
      trackIn: [],
      areas: [],
      v: 2,
    })
    // Remembered (mapMarkersSeen 2): nothing more to add, even after kinds are switched off.
    const back = normalizeMapViewSettings(saved)
    expect(upgradeMapView(back, defaultMarkerKinds(live), MAP_VIEW_FORMAT)).toBeNull()
    expect(
      upgradeMapView({ ...back, markers: [] }, defaultMarkerKinds(live), MAP_VIEW_FORMAT),
    ).toBeNull()
  })

  it('does not upgrade again a view an older build saved without v (the flag decides)', () => {
    // The user switched Remarkable (5) off; an older build saved the view, dropping `v`.
    const saved = { map: 'teyvat', kinds: ['waypoint', 'm1', 'm2'], hideFound: false }
    const read = normalizeMapViewSettings(saved)
    expect(read.v).toBe(0)
    expect(upgradeMapView(read, defaultMarkerKinds(live), MAP_VIEW_FORMAT)).toBeNull()
    // `v` alone no longer decides: a v: 2 view whose flag is unset is upgraded (once).
    const marked = normalizeMapViewSettings({ ...saved, v: 2 })
    expect(upgradeMapView(marked, defaultMarkerKinds(live), 0)?.markers).toEqual([
      1, 2, 3, 4, 5, 40, 41,
    ])
  })

  it('gives a new visitor the teleports and the default marker kinds', () => {
    const next = upgradeMapView(normalizeMapViewSettings(null), defaultMarkerKinds(live), 0)!
    expect(mapViewToSave(next, null).kinds).toEqual([
      'waypoint',
      'statue',
      'domain',
      'm1',
      'm2',
      'm3',
      'm4',
      'm5',
      'm40',
      'm41',
    ])
  })

  it('keeps unknown m<id> keys on save and drops a marker kind switched off', () => {
    const raw = {
      map: 'teyvat',
      kinds: ['m1', 'm9999', 'oculus', 'waypoint'],
      hideFound: false,
      v: 2,
    }
    const read = normalizeMapViewSettings(raw)
    expect(read.markers).toEqual([1, 9999])
    // 9999 is no kind this build knows: it stays saved like any other marker kind.
    expect(mapViewToSave(read, raw).kinds).toEqual(['waypoint', 'm1', 'm9999', 'oculus'])
    expect(mapViewToSave({ ...read, markers: [9999] }, raw).kinds).toEqual([
      'waypoint',
      'm9999',
      'oculus',
    ])
    // No format yet: left out, so the stored one stays.
    expect('v' in mapViewToSave({ ...read, v: 0 }, raw)).toBe(false)
  })
})

describe('the menu', () => {
  it('lists the groups a map has, in the contract order, with their most numerous kind’s icon', () => {
    const rail = markerRailGroups(index, kinds, 'teyvat')
    expect(rail.map((g) => [g.id, g.total, g.icon?.id])).toEqual([
      ['chests', 3, 1],
      ['enemies', 2, 120],
    ])
    expect(markerRailGroups(index, kinds, 'chasm')).toEqual([])
  })

  it('counts the icon on this map once the group is in', () => {
    const idx = parseMarkerIndex({
      v: 1,
      rev: '00000002',
      idBase: 1000000000,
      langs: ['en'],
      maps: {
        teyvat: { scene: 3, groups: { enemies: { n: 4, bytes: 0 }, other: { n: 1, bytes: 0 } } },
      },
    })!
    // Over all maps, kind 91 (30) beats 90 (3).
    expect(markerRailGroups(idx, live, 'teyvat')[0]!.icon?.id).toBe(91)
    const here = group([
      [1, 90, 0, 0, 0, 1],
      [2, 90, 0, 0, 0, 1],
      [3, 90, 0, 0, 0, 1],
      [4, 91, 0, 0, 0, 1],
    ])
    const counts = groupCounts(new Map([['enemies', here]]))
    expect(markerRailGroups(idx, live, 'teyvat', counts)[0]!.icon?.id).toBe(90)
    // A group whose kinds have no icon shows none (the plain dot).
    expect(markerRailGroups(idx, live, 'teyvat')[1]).toMatchObject({ id: 'other', icon: null })
  })

  it('lists a group’s kinds on this map, most numerous first, and filters them by name', () => {
    const rows = markerKindRows(
      kinds,
      'chests',
      groupCounts(new Map([['chests', chests]])).get('chests')!,
    )
    expect(rows.map((r) => [r.kind.id, r.total])).toEqual([
      [1, 2],
      [4, 1],
    ])
    expect(filterKindRows(rows, names, 'lux').map((r) => r.kind.id)).toEqual([4])
    expect(filterKindRows(rows, names, '  ')).toBe(rows)
    expect(tierRows(rows).map((k) => k.tier)).toEqual([1, 4])
  })

  it('leaves out a group the locales have no word for, everywhere the rail feeds', () => {
    const worded = (g: string) => g !== 'enemies'
    const rail = markerRailGroups(index, kinds, 'teyvat', new Map(), worded)
    expect(rail.map((g) => g.id)).toEqual(['chests'])
    // The canvas and the ?p= scan read the rail: an unworded group is neither loaded nor searched.
    expect(groupsToLoad(rail, new Set([120]))).toEqual([])
  })

  it('leaves a kind the names table lacks out of the tiles (and so the tier legend)', () => {
    const counts = groupCounts(new Map([['chests', chests]])).get('chests')!
    const partial = { kinds: new Map([[4, 'Luxurious Chest']]) }
    const rows = markerKindRows(kinds, 'chests', counts, partial)
    expect(rows.map((r) => r.kind.id)).toEqual([4])
    expect(tierRows(rows).map((k) => k.id)).toEqual([4])
    expect(markerKindRows(kinds, 'chests', counts, { kinds: new Map() })).toEqual([])
    // Without a table every kind with points is listed (the counts alone).
    expect(markerKindRows(kinds, 'chests', counts).map((r) => r.kind.id)).toEqual([1, 4])
  })

  it('counts the kinds on for a group’s badge and the groups to load', () => {
    const rail = markerRailGroups(index, kinds, 'teyvat')
    expect(markerKindsOn(rail[0]!, new Set([1, 5, 120]))).toBe(2)
    expect(groupsToLoad(rail, new Set([120]))).toEqual(['enemies'])
    expect(groupsToLoad(rail, new Set([300]))).toEqual([])
  })
})

describe('the region filter on markers', () => {
  const g = group([
    [1, 1, 0, 0, 0, 10],
    [2, 1, 0, 0, 0, 20],
    [3, 1, 0, 0, 0, 0],
    [4, 1, 0, 0, 0, 30],
  ])

  it('keeps the areas picked and area 0', () => {
    expect(markersInAreas(g, null, null)).toBe(g)
    expect(Array.from(markersInAreas(g, new Set([20]), null).n)).toEqual([2, 3])
    expect(markersInAreas(g, new Set([10, 20, 30]), null)).toBe(g)
  })

  it('keeps the selected marker wherever it is', () => {
    const kept = markersInAreas(g, new Set([20]), 4)
    expect(Array.from(kept.n)).toEqual([2, 3, 4])
    expect(Array.from(kept.area)).toEqual([20, 0, 30])
  })
})

describe('finding a marker', () => {
  it('finds a number in a group, sorted by number', () => {
    expect(findMarker(chests, 1)).toBe(0)
    expect(findMarker(chests, 7)).toBe(2)
    expect(findMarker(chests, 3)).toBe(-1)
    expect(findMarker(markerGroup(0), 1)).toBe(-1)
    expect(
      findLoadedMarker(
        new Map([
          ['chests', chests],
          ['enemies', enemies],
        ]),
        4,
      ),
    ).toEqual({
      group: 'enemies',
      n: 4,
      kind: 120,
      x: 2305,
      z: -740.5,
      floor: -1,
      area: 0,
    })
  })

  it('loads a map’s groups one by one, chests first, until one has it (?p=)', async () => {
    const asked: string[] = []
    const files: Record<string, MarkerGroup> = { chests, enemies }
    const load = async (id: string) => {
      asked.push(id)
      return files[id]!
    }
    expect((await findMarkerOnMap(['chests', 'enemies'], load, 2))?.kind).toBe(1)
    expect(asked).toEqual(['chests'])
    asked.length = 0
    expect((await findMarkerOnMap(['chests', 'enemies'], load, 3))?.group).toBe('enemies')
    expect(asked).toEqual(['chests', 'enemies'])
    // An id no file has opens nothing; a failed file stops the search.
    expect(await findMarkerOnMap(['chests', 'enemies'], load, 99)).toBeNull()
    const failing = async () => Promise.reject(new Error('404'))
    expect(await findMarkerOnMap(['chests'], failing, 1)).toBeNull()
  })

  it('refuses at once, fetching nothing, a number past what any file can hold', async () => {
    const asked: string[] = []
    const load = async (id: string) => {
      asked.push(id)
      return id === 'chests' ? chests : enemies
    }
    const bound = markerNumberBound(index)
    expect(bound).toBe(10)
    expect(await findMarkerOnMap(['chests', 'enemies'], load, 900_000_000, bound)).toBeNull()
    expect(await findMarkerOnMap(['chests', 'enemies'], load, 11, bound)).toBeNull()
    expect(await findMarkerOnMap(['chests', 'enemies'], load, 0, bound)).toBeNull()
    expect(asked).toEqual([])
    // Within the bound: searched as before, stopping at the first group that has it.
    expect((await findMarkerOnMap(['chests', 'enemies'], load, 7, bound))?.kind).toBe(4)
    expect(asked).toEqual(['chests'])
  })
})

describe('a link’s marker found after the scan', () => {
  const at = { selected: null, pending: 1000000007, p: '1000000007', map: 'teyvat' }

  it('opens only while nothing else was picked and the address still names it', () => {
    expect(linkStillWanted(1000000007, 'teyvat', at)).toBe(true)
    // The visitor picked a point (or a marker) meanwhile.
    expect(linkStillWanted(1000000007, 'teyvat', { ...at, selected: 300012 })).toBe(false)
    // …and closed it again: the page gave up waiting on the link then.
    expect(linkStillWanted(1000000007, 'teyvat', { ...at, pending: null })).toBe(false)
    // Another ?p= in the address, or none.
    expect(linkStillWanted(1000000007, 'teyvat', { ...at, p: '1000000008' })).toBe(false)
    expect(linkStillWanted(1000000007, 'teyvat', { ...at, p: undefined })).toBe(false)
    // Another map shown.
    expect(linkStillWanted(1000000007, 'teyvat', { ...at, map: 'chasm' })).toBe(false)
  })
})

describe('the card', () => {
  const floors = [{ id: 1010101 }]
  const groups = [{ id: 10101 }]

  it('tells a floor from a layer group by looking the id up', () => {
    expect(markerFloor(0, floors, groups)).toBeNull()
    expect(markerFloor(1010101, floors, groups)).toEqual({ floor: 1010101 })
    expect(markerFloor(10101, floors, groups)).toBe('underground')
    expect(markerFloor(-1, floors, groups)).toBe('underground')
    expect(markerFloor(555, floors, groups)).toBeNull()
    expect(markerFloorToShow(1010101, floors)).toBe(1010101)
    expect(markerFloorToShow(10101, floors)).toBeNull()
  })

  it("opens a marker known only by its layer group on that group's default floor", () => {
    const fl = [{ id: 1010101 }, { id: 1010102 }]
    const gr = [{ id: 10101, defaultFloor: 1010102, floors: [1010101, 1010102] }]
    expect(markerFloorToShow(10101, fl, gr)).toBe(1010102)
    expect(markerFloorToShow(1010101, fl, gr)).toBe(1010101)
    expect(markerFloorToShow(0, fl, gr)).toBeNull()
    expect(markerFloorToShow(-1, fl, gr)).toBeNull()
    expect(markerFloorToShow(555, fl, gr)).toBeNull()
    // A default that is another group's floor: the group's own first floor.
    expect(markerFloorToShow(10101, fl, [{ ...gr[0]!, defaultFloor: 999 }])).toBe(1010101)
  })

  it('leaves the cave shown when a point on the surface is picked', () => {
    const fl = [{ id: 1010101 }, { id: 1010102 }]
    const gr = [{ id: 10101, defaultFloor: 1010102, floors: [1010101, 1010102] }]
    expect(floorAfterPick(0, 1010101, fl, gr)).toBeNull()
    expect(floorAfterPick(1010102, 1010101, fl, gr)).toBe(1010102)
    expect(floorAfterPick(10101, null, fl, gr)).toBe(1010102)
    // Underground in no known group: what is shown stays.
    expect(floorAfterPick(-1, 1010101, fl, gr)).toBe(1010101)
    expect(floorAfterPick(-1, null, fl, gr)).toBeNull()
  })

  it('builds the place line from the area and the floor name', () => {
    const places = new Map([[1, { area: 'Starfell Valley', region: 'Mondstadt' }]])
    expect(placeLine('', 1, 'Teyvat', places)).toEqual(['Starfell Valley', 'Mondstadt'])
    expect(placeLine('Underground', 1, 'Teyvat', places)).toEqual([
      'Underground',
      'Starfell Valley',
      'Mondstadt',
    ])
    expect(placeLine('', 0, 'Teyvat', places)).toEqual(['Teyvat'])
  })
})

describe('the underground badge (T28)', () => {
  // Made-up ids: floors 31, 32 of layer group 3001 and floor 41 of group 3002.
  const floors = [
    { id: 31, group: 3001, level: 1 },
    { id: 32, group: 3001, level: 2 },
    { id: 41, group: 3002, level: 1 },
  ]
  const groups = [{ id: 3001 }, { id: 3002 }]

  it('marks floors, layer groups and the unknown floor under the surface, not the surface or stray ids', () => {
    const floor = Int32Array.from([0, 31, 3001, -1, 77, 41])
    expect([...undergroundMarkers(floor, floors, groups)]).toEqual([0, 1, 1, 1, 0, 1])
  })

  it('is the accent badge on the point\u2019s own floor, grey elsewhere, none on the surface', () => {
    const state = (floor: number, picked: number | null) => {
      const group = picked === null ? null : (floors.find((f) => f.id === picked)?.group ?? null)
      const under = undergroundMarkers([floor], floors, groups)[0] === 1
      return markerBadge(under, markerOnFloor(floor, picked, group))
    }
    expect(state(0, null)).toBe(null)
    expect(state(0, 31)).toBe(null)
    // An exact floor: here only on it.
    expect(state(31, null)).toBe('other')
    expect(state(31, 31)).toBe('here')
    expect(state(31, 32)).toBe('other')
    expect(state(31, 41)).toBe('other')
    // A layer group with no exact floor: here on any floor of that group.
    expect(state(3001, null)).toBe('other')
    expect(state(3001, 32)).toBe('here')
    expect(state(3001, 41)).toBe('other')
    // Underground, floor unknown: never on the floor shown.
    expect(state(-1, 31)).toBe('other')
  })

  it('reads a game point\u2019s floor id', () => {
    expect(pointBadge(0, null)).toBe(null)
    expect(pointBadge(0, 31)).toBe(null)
    expect(pointBadge(31, null)).toBe('other')
    expect(pointBadge(31, 31)).toBe('here')
    expect(pointBadge(31, 32)).toBe('other')
  })
})
