/**
 * The /map page's pure parts (docs/plans/interactive-map.md, phase 1;
 * design E): the menu's groups and counts, which points the canvas gets,
 * the floor picker's list, the dotted entrance lines, the point link and the
 * detail card's place line. No Vue, no fetch; the page builds on this and
 * on map-model.ts.
 */
import { kindShownAt, POINT_KINDS, type PointState } from './map-model'
import type {
  LayerFloor,
  LayerGroup,
  MapData,
  MapInfo,
  MapPoint,
  MapRegion,
  MapText,
  PointKind,
} from './map-types'
import { areaPercent, averagePercent } from './world'

// ---- the menu -------------------------------------------------------------------------------

/** The menu's groups, in order. Phase 1 has teleports only; later phases append theirs. */
export const MAP_GROUPS = ['teleports'] as const
export type MapGroupId = (typeof MAP_GROUPS)[number]

/** Which group each kind sits in (a new kind must name its group). */
export const KIND_GROUP: Readonly<Record<PointKind, MapGroupId>> = Object.freeze({
  waypoint: 'teleports',
  statue: 'teleports',
  domain: 'teleports',
})

export interface KindRow {
  kind: PointKind
  /** Points of this kind on the map. */
  total: number
  /** How many the account has unlocked; null when nobody's progress is known. */
  unlocked: number | null
}

export interface MenuGroup {
  id: MapGroupId
  kinds: KindRow[]
}

/**
 * The menu for one map: its groups in order, each kind with its counts. A
 * kind with no point on the map is left out, and so is a group left empty
 * (the future groups never show before their data exists).
 */
export function menuGroups(
  map: MapInfo,
  points: readonly MapPoint[],
  states: ReadonlyMap<number, PointState>,
): MenuGroup[] {
  const total = new Map<PointKind, number>()
  const unlocked = new Map<PointKind, number>()
  let known = false
  for (const p of points) {
    if (p.scene !== map.scene) continue
    total.set(p.kind, (total.get(p.kind) ?? 0) + 1)
    const state = states.get(p.id)
    if (state && state !== 'unknown') known = true
    if (state === 'unlocked') unlocked.set(p.kind, (unlocked.get(p.kind) ?? 0) + 1)
  }
  return MAP_GROUPS.map((id) => ({
    id,
    kinds: POINT_KINDS.filter((kind) => KIND_GROUP[kind] === id && (total.get(kind) ?? 0) > 0).map(
      (kind) => ({
        kind,
        total: total.get(kind)!,
        unlocked: known ? (unlocked.get(kind) ?? 0) : null,
      }),
    ),
  })).filter((group) => group.kinds.length > 0)
}

/**
 * The points the canvas gets: Hide found leaves out the unlocked ones (a
 * teleport is "found" once unlocked), except the selected point, which
 * always stays. Kinds turned off are the canvas's own `kinds` (it fades them).
 */
export function shownPoints(
  points: readonly MapPoint[],
  states: ReadonlyMap<number, PointState>,
  hideFound: boolean,
  selected: number | null,
): readonly MapPoint[] {
  if (!hideFound) return points
  return points.filter((p) => p.id === selected || states.get(p.id) !== 'unlocked')
}

/** How many of a group's kinds are on (the rail's badge). */
export function kindsOn(group: MenuGroup, on: readonly PointKind[]): number {
  return group.kinds.filter((row) => on.includes(row.kind)).length
}

/** A group's unlocked / total over its kinds (the flyout's foot); null when progress is unknown. */
export function groupFound(group: MenuGroup): { have: number; total: number } | null {
  if (!group.kinds.length || group.kinds.some((row) => row.unlocked === null)) return null
  return {
    have: group.kinds.reduce((sum, row) => sum + (row.unlocked ?? 0), 0),
    total: group.kinds.reduce((sum, row) => sum + row.total, 0),
  }
}

/**
 * The points inside a set of level-1 areas (`MapPoint.area`); every point
 * when `areas` is null. The menu's counts are taken over this list, so a
 * region filter (a later step) narrows them without another code path.
 */
export function pointsInAreas(
  points: readonly MapPoint[],
  areas: ReadonlySet<number> | null,
): readonly MapPoint[] {
  return areas ? points.filter((p) => areas.has(p.area)) : points
}

/** Whether a kind that is on is not drawn at this zoom (the "Zoom in to see more" hint). */
export function hiddenByZoom(kinds: readonly PointKind[], level: number): boolean {
  return kinds.some((kind) => !kindShownAt(kind, level))
}

/** The upload switch (`gi_off` name) that leaves exploration out. */
export const EXPLORATION_SWITCH = 'gi_exploration'

/** Why Hide found can't work, for its hint: no account, no capture with exploration, or Capture leaves it out. */
export type HideFoundBlock = 'signIn' | 'capture' | 'notShared'

/**
 * What stops Hide found (L4): null while the account's progress is known;
 * signed out, sign in; an account whose newest capture leaves exploration
 * out, that; else no capture has it yet.
 */
export function hideFoundBlock(
  account: { latest?: { off?: readonly string[] } | null } | null,
  progressKnown: boolean,
): HideFoundBlock | null {
  if (progressKnown) return null
  if (!account) return 'signIn'
  return account.latest?.off?.includes(EXPLORATION_SWITCH) ? 'notShared' : 'capture'
}

// ---- regions --------------------------------------------------------------------------------

/** The map the region panel's first tab is about. */
export const TEYVAT_MAP_ID = 'teyvat'

/** The zoom level a picked region opens at (the playground's "perfect zoom"). */
export const REGION_ZOOM_LEVEL = 4

/**
 * The region panel group of Teyvat's regions, from the data: the group most
 * regions on the Teyvat map belong to (10 at 7.2); null without that map.
 */
export function teyvatGroup(data: Pick<MapData, 'maps' | 'regions'>): number | null {
  const scene = data.maps.find((m) => m.id === TEYVAT_MAP_ID)?.scene
  if (scene === undefined) return null
  const count = new Map<number, number>()
  for (const r of data.regions) {
    if (r.scenes[0] === scene) count.set(r.group, (count.get(r.group) ?? 0) + 1)
  }
  let best: number | null = null
  for (const [group, n] of count) {
    const held = best === null ? -1 : count.get(best)!
    if (n > held || (n === held && group < best!)) best = group
  }
  return best
}

/**
 * Where a region centres: the game's spot (`x`, `z`), else its waypoint's
 * position, else null (nowhere to go).
 */
export function regionCentre(
  region: MapRegion,
  pointById: ReadonlyMap<number, MapPoint>,
): { x: number; z: number } | null {
  if (region.x || region.z) return { x: region.x, z: region.z }
  const scene = region.scenes[0]
  const p =
    region.point && scene !== undefined ? pointById.get(scene * 100000 + region.point) : undefined
  return p ? { x: p.x, z: p.z } : null
}

/**
 * The level-1 area a region's centre lies in: its waypoint's area, else the
 * area of the surface point of its scene nearest the centre; 0 when none.
 */
export function regionArea(
  region: MapRegion,
  points: readonly MapPoint[],
  pointById: ReadonlyMap<number, MapPoint>,
): number {
  const scene = region.scenes[0]
  if (scene === undefined) return 0
  const own = region.point ? pointById.get(scene * 100000 + region.point) : undefined
  if (own?.area) return own.area
  let best: MapPoint | null = null
  let distance = Infinity
  for (const p of points) {
    if (p.scene !== scene || p.floor || !p.area) continue
    const d = (p.x - region.x) ** 2 + (p.z - region.z) ** 2
    if (d < distance) {
      distance = d
      best = p
    }
  }
  return best?.area ?? 0
}

/** A world area row as the collections' `areas` section has it (level-1 rows are the ones points name). */
export interface ExploreAreaRow {
  scene: unknown
  area1: unknown
  level: unknown
  city: unknown
  exploreTotal: unknown
}

/**
 * Each region's exploration percent, the World page's way (`areaPercent`
 * per area, then the average). MapTagData names no city, so a region is
 * matched to its world city by the area its centre lies in, and takes that
 * city's areas on the region's own scenes (Inazuma is Teyvat's Inazuma,
 * Enkanomiya its own map). An empty map without exploration; null for a
 * region with no figure (never 0 for unknown).
 */
export function regionExploration(
  regions: readonly MapRegion[],
  points: readonly MapPoint[],
  areaRows: readonly ExploreAreaRow[],
  explore: Readonly<Record<string, number>> | null | undefined,
): Map<number, number | null> {
  const out = new Map<number, number | null>()
  if (!explore) return out
  const top = new Map<number, { scene: number; city: number; total: number }>()
  for (const row of areaRows) {
    if (Number(row.level) !== 1) continue
    const area1 = Number(row.area1)
    if (!area1 || top.has(area1)) continue
    top.set(area1, {
      scene: Number(row.scene) || 0,
      city: Number(row.city) || 0,
      total: Number(row.exploreTotal) || 0,
    })
  }
  const pointById = new Map(points.map((p) => [p.id, p]))
  for (const region of regions) {
    const city = top.get(regionArea(region, points, pointById))?.city ?? 0
    const percents: (number | null)[] = []
    if (city) {
      for (const [area1, have] of Object.entries(explore)) {
        const row = top.get(Number(area1))
        if (!row || row.city !== city || !region.scenes.includes(row.scene)) continue
        percents.push(areaPercent(have, row.total))
      }
    }
    out.set(region.id, averagePercent(percents))
  }
  return out
}

/** One card of the region panel. */
export interface RegionCard {
  id: number
  /** The map it is on (its first scene's). */
  mapId: string
  name: string
  /** Where picking it centres the map (game units). */
  x: number
  z: number
  /** Percent explored; null when unknown (shown as nothing, never 0%). */
  percent: number | null
}

/**
 * The region panel's two lists: Teyvat's regions (the Teyvat group, on the
 * Teyvat map) and the other maps' (any other region whose first scene is a
 * map the page has). In the game panel's order: `sort` high first, then id.
 * A region with nowhere to centre is left out.
 */
export function regionCards(
  data: MapData,
  text: MapText | null,
  percents: ReadonlyMap<number, number | null>,
): { teyvat: RegionCard[]; other: RegionCard[] } {
  const group = teyvatGroup(data)
  const pointById = new Map(data.points.map((p) => [p.id, p]))
  const teyvat: RegionCard[] = []
  const other: RegionCard[] = []
  const rows = [...data.regions].sort((a, b) => b.sort - a.sort || a.id - b.id)
  for (const region of rows) {
    const map = data.maps.find((m) => m.scene === region.scenes[0])
    const at = map ? regionCentre(region, pointById) : null
    if (!map || !at) continue
    const card: RegionCard = {
      id: region.id,
      mapId: map.id,
      name: text?.regions[String(region.id)] || text?.maps[map.id] || map.id,
      x: at.x,
      z: at.z,
      percent: percents.get(region.id) ?? null,
    }
    if (region.group === group && map.id === TEYVAT_MAP_ID) teyvat.push(card)
    else other.push(card)
  }
  return { teyvat, other }
}

/** A region name drawn on the map (MapCanvas `regionLabels`). */
export interface RegionLabel {
  x: number
  z: number
  name: string
  /** The % text ("87.3%"); null without exploration. */
  percent: string | null
}

// ---- floors ---------------------------------------------------------------------------------

/** One row of the floor picker: a floor (or null, the surface) and its level. */
export interface FloorChoice {
  floor: number | null
  level: number
  /** The floor's name in map text ('' for the surface or a floor without one). */
  name: string
}

/**
 * The floor picker's rows for a layer group: the surface and the group's
 * floors, highest first, the surface where level 0 would sit (above the
 * basements, below the upper floors and a floor at level 0).
 */
export function floorChoices(
  group: LayerGroup,
  floors: readonly LayerFloor[],
  text: MapText | null,
): FloorChoice[] {
  const byId = new Map(floors.map((f) => [f.id, f]))
  const rows: FloorChoice[] = group.floors.flatMap((id) => {
    const floor = byId.get(id)
    return floor
      ? [{ floor: floor.id, level: floor.level, name: text?.floors[String(floor.id)] ?? '' }]
      : []
  })
  rows.sort((a, b) => b.level - a.level || (a.floor ?? 0) - (b.floor ?? 0))
  const at = rows.findIndex((row) => row.level < 0)
  rows.splice(at < 0 ? rows.length : at, 0, { floor: null, level: 0, name: '' })
  return rows
}

/** A floor's short label: B1, B2… below the surface, 1F, 2F… above it. */
export function floorTag(level: number): { below: boolean; n: number } {
  return level < 0 ? { below: true, n: -level } : { below: false, n: level }
}

/** A line in game units, from (x0, z0) to (x1, z1). */
export interface MapLine {
  x0: number
  z0: number
  x1: number
  z1: number
}

/** Entrance lines drawn at most (the nearest first). */
export const MAX_ENTRANCE_LINES = 3

/**
 * The dotted entrance lines to a selected point on a floor. The game data
 * marks no entrances, so they come from the surface: the Teleport Waypoints
 * of the same scene on the surface inside the floor's group's bounds, the
 * nearest few, each joined to the point. None for a surface point, or a
 * group without bounds.
 */
export function entranceLines(
  point: MapPoint | null | undefined,
  points: readonly MapPoint[],
  groups: readonly LayerGroup[],
  floors: readonly LayerFloor[],
): MapLine[] {
  if (!point || !point.floor) return []
  const floor = floors.find((f) => f.id === point.floor)
  const group = floor && groups.find((g) => g.id === floor.group)
  if (!group || (!group.x0 && !group.x1 && !group.z0 && !group.z1)) return []
  const lx = Math.min(group.x0, group.x1)
  const hx = Math.max(group.x0, group.x1)
  const lz = Math.min(group.z0, group.z1)
  const hz = Math.max(group.z0, group.z1)
  return points
    .filter(
      (p) =>
        p.scene === point.scene &&
        p.floor === 0 &&
        p.kind === 'waypoint' &&
        p.x >= lx &&
        p.x <= hx &&
        p.z >= lz &&
        p.z <= hz,
    )
    .map((p) => ({ p, d: Math.hypot(p.x - point.x, p.z - point.z) }))
    .sort((a, b) => a.d - b.d || a.p.id - b.p.id)
    .slice(0, MAX_ENTRANCE_LINES)
    .map(({ p }) => ({ x0: p.x, z0: p.z, x1: point.x, z1: point.z }))
}

// ---- links ----------------------------------------------------------------------------------

/** A point's own address: /map?m=<map>&p=<point id>. */
export function pointLink(origin: string, map: MapInfo, pointId: number): string {
  return `${origin}/map?m=${encodeURIComponent(map.id)}&p=${pointId}`
}

/** `?p=`'s point id, or null when it isn't one. */
export function parsePointId(raw: unknown): number | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string' || !/^\d{1,12}$/.test(value)) return null
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

/** The map a point is on (by scene). */
export function mapOfPoint(maps: readonly MapInfo[], point: MapPoint): MapInfo | undefined {
  return maps.find((m) => m.scene === point.scene)
}

// ---- the detail card ------------------------------------------------------------------------

/** A level-1 area's name and its region's (cities) name; either may be ''. */
export interface AreaPlace {
  area: string
  region: string
}

/**
 * Level-1 areas by the id points carry (`area1`), with their names and
 * their region's, from the collections' `areas` and `cities` rows.
 */
export function areaPlaces(
  areas: readonly { id: number; area1: unknown; level: unknown; city: unknown }[],
  areaName: (id: number) => string,
  cityName: (id: number) => string,
): Map<number, AreaPlace> {
  const out = new Map<number, AreaPlace>()
  for (const row of areas) {
    if (Number(row.level) !== 1) continue
    const area1 = Number(row.area1)
    if (!area1 || out.has(area1)) continue
    const city = Number(row.city)
    out.set(area1, { area: areaName(row.id), region: city ? cityName(city) : '' })
  }
  return out
}

/**
 * The card's place line, as parts joined with " · ": on a floor, the
 * floor's name; then the area and its region (the region once when the two
 * are named alike); the map's name when nothing else is known.
 */
export function placeParts(
  point: MapPoint,
  mapName: string,
  places: ReadonlyMap<number, AreaPlace> | null,
  text: MapText | null,
): string[] {
  const parts: string[] = []
  const floorName = point.floor ? text?.floors[String(point.floor)] : ''
  if (floorName) parts.push(floorName)
  const place = places?.get(point.area)
  if (place?.area) parts.push(place.area)
  if (place?.region && place.region !== place.area) parts.push(place.region)
  if (!place?.area && !place?.region && mapName) parts.push(mapName)
  return parts
}

// ---- loading --------------------------------------------------------------------------------

/**
 * A load cached per key as its promise, so every caller shares one
 * request. A failed load is dropped (only while it is still the one held),
 * so the next call, a "Try again", fetches again.
 */
export function cachedLoad<K, V>(load: (key: K) => Promise<V>): (key: K) => Promise<V> {
  const made = new Map<K, Promise<V>>()
  return (key) => {
    let found = made.get(key)
    if (!found) {
      const mine = load(key)
      mine.catch(() => {
        if (made.get(key) === mine) made.delete(key)
      })
      made.set(key, mine)
      found = mine
    }
    return found
  }
}
