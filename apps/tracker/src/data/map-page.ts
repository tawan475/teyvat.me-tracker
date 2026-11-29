/**
 * The /map page's pure parts (docs/plans/interactive-map.md, phase 1;
 * design E): the menu's groups and counts, which points the canvas gets,
 * the floor picker's list, the dotted entrance lines, the point link and the
 * detail card's place line. No Vue, no fetch; the page builds on this and
 * on map-model.ts.
 */
import { kindShownAt, POINT_KINDS, type PointState } from './map-model'
import type { LayerFloor, LayerGroup, MapInfo, MapPoint, MapText, PointKind } from './map-types'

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
