/**
 * The map page's marker parts (map-p2, design E / G2): the rail's marker
 * groups, a group's tiles with their counts on the map, the default kinds
 * of the saved view, the region filter on markers, finding a marker by its
 * number (`?p=` links) and the card's floor line. Pure: no fetch, no Vue;
 * MapPage.vue builds on these, over T1's readers (map-markers.ts).
 */
import { foldText } from './map-model'
import {
  countByKind,
  markerGroup,
  markerKindName,
  type MarkerGroup,
  type MarkerIndex,
  type MarkerKind,
  type MarkerKinds,
  type MarkerNames,
} from './map-markers'
import type { LayerFloor, LayerGroup } from './map-types'

// ---- the saved view's defaults ------------------------------------------------------------

/** The chest kinds on by default besides the tiered four (by `ref`). */
const DEFAULT_REFS: ReadonlySet<string> = new Set(['chest.remarkable'])

/** Groups whose every kind is on by default. */
const DEFAULT_GROUPS: ReadonlySet<string> = new Set(['oculi'])

/**
 * The marker kinds a new view starts with (and an old one gets once): the
 * tiered chests, Remarkable chests and every oculus, read from kinds.json
 * (never fixed ids), in its order.
 */
export function defaultMarkerKinds(kinds: Pick<MarkerKinds, 'kinds'>): number[] {
  return kinds.kinds
    .filter(
      (k) =>
        (k.group === 'chests' && (k.tier !== undefined || DEFAULT_REFS.has(k.ref))) ||
        DEFAULT_GROUPS.has(k.group),
    )
    .map((k) => k.id)
}

// ---- the rail and the flyout --------------------------------------------------------------

/** One tile of a marker group's flyout: the kind and its points on the map shown. */
export interface MarkerKindRow {
  kind: MarkerKind
  total: number
}

/** A marker group on the rail: its key, its points on the map, and the kind whose icon it shows. */
export interface MarkerRailGroup {
  id: string
  total: number
  icon: MarkerKind | null
  /** The kind ids of this group (every map). */
  kinds: readonly number[]
}

/**
 * The rail's marker groups for one map: every group the index lists with
 * points on it, in kinds.json's group order, among those `shown` passes (the
 * page passes the groups its locales have a word for: a group a newer
 * kinds.json added is left out everywhere, never shown as a raw key). Each
 * shows the icon of its most numerous kind with an icon: counted on this map
 * when the group's file is in (`counts`), else over all maps (kinds.json `n`).
 */
export function markerRailGroups(
  index: MarkerIndex,
  kinds: MarkerKinds,
  mapId: string,
  counts: ReadonlyMap<string, ReadonlyMap<number, number>> = new Map(),
  shown: (group: string) => boolean = () => true,
): MarkerRailGroup[] {
  const listed = index.maps[mapId]?.groups
  const out: MarkerRailGroup[] = []
  for (const id of kinds.groups) {
    if (!shown(id)) continue
    const total = listed?.[id]?.n ?? 0
    if (total <= 0) continue
    const own = kinds.kinds.filter((k) => k.group === id)
    const here = counts.get(id)
    const count = (k: MarkerKind) => (here ? (here.get(k.id) ?? 0) : k.n)
    let icon: MarkerKind | null = null
    for (const k of own) {
      if (!k.icon || count(k) <= 0) continue
      if (!icon || count(k) > count(icon)) icon = k
    }
    out.push({ id, total, icon, kinds: own.map((k) => k.id) })
  }
  return out
}

/** Points per kind of each loaded group file (one map's), for the rail and the tiles. */
export function groupCounts(
  groups: ReadonlyMap<string, MarkerGroup>,
): Map<string, Map<number, number>> {
  const out = new Map<string, Map<number, number>>()
  for (const [id, group] of groups) out.set(id, countByKind(group))
  return out
}

/**
 * A group's tiles on one map: its kinds with a point there, the most
 * numerous first (then by id). With `names`, a kind the names table lacks
 * is left out (its pins still draw; it is never listed by its `ref`).
 */
export function markerKindRows(
  kinds: MarkerKinds,
  group: string,
  counts: ReadonlyMap<number, number>,
  names?: MarkerNames,
): MarkerKindRow[] {
  return kinds.kinds
    .filter(
      (k) =>
        k.group === group && (counts.get(k.id) ?? 0) > 0 && (!names || !!names.kinds.get(k.id)),
    )
    .map((kind) => ({ kind, total: counts.get(kind.id)! }))
    .sort((a, b) => b.total - a.total || a.kind.id - b.kind.id)
}

/** Groups with more kinds than this get the flyout's search box over their tiles. */
export const TILE_SEARCH_FROM = 24

/** The tiles whose kind name holds the query (case and accents folded); all for an empty one. */
export function filterKindRows(
  rows: readonly MarkerKindRow[],
  names: MarkerNames,
  query: string,
): readonly MarkerKindRow[] {
  const q = foldText(query)
  if (!q) return rows
  return rows.filter((row) => foldText(markerKindName(row.kind, names, '')).includes(q))
}

/** The tier legend of a group's tiles: its tiered kinds, by tier. */
export function tierRows(rows: readonly MarkerKindRow[]): MarkerKind[] {
  return rows
    .map((row) => row.kind)
    .filter((k) => k.tier !== undefined)
    .sort((a, b) => a.tier! - b.tier!)
}

/** How many of a rail group's kinds are on (its badge). */
export function markerKindsOn(group: MarkerRailGroup, on: ReadonlySet<number>): number {
  return group.kinds.reduce((n, id) => n + (on.has(id) ? 1 : 0), 0)
}

// ---- the canvas ---------------------------------------------------------------------------

/**
 * The groups whose file the canvas needs: those with a kind switched on,
 * in kinds.json's order, among the groups the map has.
 */
export function groupsToLoad(rail: readonly MarkerRailGroup[], on: ReadonlySet<number>): string[] {
  return rail.filter((g) => g.kinds.some((id) => on.has(id))).map((g) => g.id)
}

/**
 * A group under the region filter (R1): the points inside `areas`, those of
 * no known area (0: never hidden by a filter) and the marker numbered
 * `keepN` wherever it is (the selected one stays, as points do). The group
 * itself when there is no filter or nothing is left out.
 */
export function markersInAreas(
  group: MarkerGroup,
  areas: ReadonlySet<number> | null,
  keepN: number | null,
): MarkerGroup {
  if (!areas) return group
  const keep = (i: number) =>
    group.area[i] === 0 || areas.has(group.area[i]!) || group.n[i] === keepN
  let kept = 0
  for (let i = 0; i < group.length; i++) if (keep(i)) kept++
  if (kept === group.length) return group
  const out = markerGroup(kept)
  let at = 0
  for (let i = 0; i < group.length; i++) {
    if (!keep(i)) continue
    out.n[at] = group.n[i]!
    out.kind[at] = group.kind[i]!
    out.x[at] = group.x[i]!
    out.z[at] = group.z[i]!
    out.floor[at] = group.floor[i]!
    out.area[at] = group.area[i]!
    at++
  }
  return out
}

// ---- finding a marker ---------------------------------------------------------------------

/** The index of marker number `n` in a group (points are sorted by number), or -1. */
export function findMarker(group: MarkerGroup, n: number): number {
  let lo = 0
  let hi = group.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const at = group.n[mid]!
    if (at === n) return mid
    if (at < n) lo = mid + 1
    else hi = mid - 1
  }
  return -1
}

/** One marker as the card and the link read it. */
export interface FoundMarker {
  group: string
  n: number
  kind: number
  x: number
  z: number
  floor: number
  area: number
}

/** The marker at `i` of a group as a plain record. */
export function markerAt(group: MarkerGroup, id: string, i: number): FoundMarker {
  return {
    group: id,
    n: group.n[i]!,
    kind: group.kind[i]!,
    x: group.x[i]!,
    z: group.z[i]!,
    floor: group.floor[i]!,
    area: group.area[i]!,
  }
}

/** Marker number `n` among loaded groups, or null. */
export function findLoadedMarker(
  groups: ReadonlyMap<string, MarkerGroup>,
  n: number,
): FoundMarker | null {
  for (const [id, group] of groups) {
    const i = findMarker(group, n)
    if (i >= 0) return markerAt(group, id, i)
  }
  return null
}

/**
 * Marker number `n` on a map (`?p=` links): the map's groups loaded one by
 * one in `order` (kinds.json's, chests first), stopping at the first that
 * has it. Null when none has it, or a group fails to load, and at once,
 * with nothing loaded, when `n` is past `maxN` (`markerNumberBound`: no file
 * can hold it). Each group is asked for once; `load` keeps what it loaded.
 */
export async function findMarkerOnMap(
  order: readonly string[],
  load: (group: string) => Promise<MarkerGroup>,
  n: number,
  maxN = Infinity,
): Promise<FoundMarker | null> {
  if (!(n >= 1 && n <= maxN)) return null
  for (const id of order) {
    let group: MarkerGroup
    try {
      group = await load(id)
    } catch {
      return null
    }
    const i = findMarker(group, n)
    if (i >= 0) return markerAt(group, id, i)
  }
  return null
}

/**
 * Whether a link's marker, found after its groups loaded, is still to be
 * opened: only while the visitor has picked nothing else (`selected` null,
 * and the page still waiting on that link), the address still names it
 * (`p`) and the map is the one searched.
 */
export function linkStillWanted(
  wanted: number,
  searchedMap: string,
  now: { selected: number | null; pending: number | null; p: unknown; map: string | undefined },
): boolean {
  return (
    now.selected === null &&
    now.pending === wanted &&
    now.p === String(wanted) &&
    now.map === searchedMap
  )
}

// ---- the card -----------------------------------------------------------------------------

/**
 * Where a marker's floor puts it, for the card's place line: on a floor
 * (its id, named from map text), underground (a layer group's id, or -1:
 * the floor unknown), or on the surface (null). Told apart by looking the
 * id up, never by counting digits (contract).
 */
export function markerFloor(
  floor: number,
  floors: readonly Pick<LayerFloor, 'id'>[],
  groups: readonly Pick<LayerGroup, 'id'>[],
): { floor: number } | 'underground' | null {
  if (floor === 0) return null
  if (floor > 0 && floors.some((f) => f.id === floor)) return { floor }
  if (floor === -1 || groups.some((g) => g.id === floor)) return 'underground'
  return null
}

// ---- the underground badge (T28) ------------------------------------------------------------

/**
 * The game's badge on a pin of a point under the surface (the user,
 * 2026-12-12: "just like in game"): `here` while the map shows that point's
 * own floor (the accent disc), `other` while it shows another floor or the
 * surface (the grey disc).
 */
export type UndergroundBadge = 'here' | 'other'

/**
 * Which markers of a scene are under the surface (1) by their floor values,
 * as `markerFloor` reads them: a floor of the map, a layer group (no exact
 * floor) or -1. Made once per scene and floor list, read per pin.
 */
export function undergroundMarkers(
  floor: ArrayLike<number>,
  floors: readonly Pick<LayerFloor, 'id'>[],
  groups: readonly Pick<LayerGroup, 'id'>[],
): Uint8Array {
  const out = new Uint8Array(floor.length)
  const floorIds = new Set(floors.map((f) => f.id))
  const groupIds = new Set(groups.map((g) => g.id))
  for (let i = 0; i < floor.length; i++) {
    const f = floor[i]!
    if (f === 0) continue
    if ((f > 0 && floorIds.has(f)) || f === -1 || groupIds.has(f)) out[i] = 1
  }
  return out
}

/**
 * A marker's badge: none on the surface; `here` when the floor picked is
 * its own (`markerOnFloor`: its floor, or its layer group while the picker
 * shows a floor of that group), else `other`.
 */
export function markerBadge(underground: boolean, onFloor: boolean): UndergroundBadge | null {
  if (!underground) return null
  return onFloor ? 'here' : 'other'
}

/** A game point's badge (its MapLayerFloor id, 0 the surface): `here` on the floor picked. */
export function pointBadge(floor: number, picked: number | null): UndergroundBadge | null {
  if (!floor) return null
  return floor === picked ? 'here' : 'other'
}

/**
 * The floor the map shows when a marker is opened: its own floor's id; for a
 * marker known only to be in a layer group (its floor is the group's id), the
 * group's default floor, so a chest under a cave opens with that cave's floor
 * picked; else none (the surface, and -1: underground in no known group).
 */
export function markerFloorToShow(
  floor: number,
  floors: readonly Pick<LayerFloor, 'id'>[],
  groups: readonly Pick<LayerGroup, 'id' | 'defaultFloor' | 'floors'>[] = [],
): number | null {
  if (floor <= 0) return null
  if (floors.some((f) => f.id === floor)) return floor
  const group = groups.find((g) => g.id === floor)
  if (!group) return null
  const to = group.floors.includes(group.defaultFloor) ? group.defaultFloor : group.floors[0]
  return to !== undefined && floors.some((f) => f.id === to) ? to : null
}

/**
 * The floor the map shows once a point or marker on `floor` is picked: the
 * one `markerFloorToShow` opens, the surface (null) for one on the surface,
 * so picking it leaves the cave that was shown; a marker underground in no
 * known group (-1) keeps what is shown.
 */
export function floorAfterPick(
  floor: number,
  shown: number | null,
  floors: readonly Pick<LayerFloor, 'id'>[],
  groups: readonly Pick<LayerGroup, 'id' | 'defaultFloor' | 'floors'>[],
): number | null {
  return floor < 0 ? shown : markerFloorToShow(floor, floors, groups)
}

// ---- areas for points that have none ------------------------------------------------------

/** Side of the cells `fillAreas` sorts its reference points into, in map units. */
const AREA_CELL = 256
/** How many rings of cells around a point are searched before giving up (about 2,000 units). */
const AREA_RINGS = 8

/**
 * Gives every point of `targets` that has no area (0) the area of the nearest
 * point that has one, among `references` (in place). About one marker in
 * eight comes without an area, and Capture's own chests have none: left at 0
 * they stayed on the map under every region filter and in every count (the
 * user's report of 2026-12-09). A point with no reference within
 * `AREA_RINGS` cells keeps 0 (a map whose markers have no areas at all).
 * References are read before anything is written, so a filled point never
 * passes its guess on.
 */
export function fillAreas(
  targets: readonly MarkerGroup[],
  references: readonly MarkerGroup[] = targets,
): void {
  const cells = new Map<number, number[]>()
  const key = (cx: number, cz: number) => cx * 65536 + cz
  for (const g of references) {
    for (let i = 0; i < g.length; i++) {
      const area = g.area[i]!
      if (area === 0) continue
      const k = key(Math.floor(g.x[i]! / AREA_CELL), Math.floor(g.z[i]! / AREA_CELL))
      let cell = cells.get(k)
      if (!cell) cells.set(k, (cell = []))
      cell.push(g.x[i]!, g.z[i]!, area)
    }
  }
  if (!cells.size) return
  const fills: [MarkerGroup, number, number][] = []
  for (const g of targets) {
    for (let i = 0; i < g.length; i++) {
      if (g.area[i] !== 0) continue
      const x = g.x[i]!
      const z = g.z[i]!
      const cx = Math.floor(x / AREA_CELL)
      const cz = Math.floor(z / AREA_CELL)
      let best = Infinity
      let area = 0
      for (let ring = 0; ring <= AREA_RINGS; ring++) {
        // A nearer point can only be in a further ring while the best is past this ring's inner edge.
        if (best <= ((ring - 1) * AREA_CELL) ** 2 && ring > 0) break
        for (let dx = -ring; dx <= ring; dx++) {
          for (let dz = -ring; dz <= ring; dz++) {
            if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue
            const cell = cells.get(key(cx + dx, cz + dz))
            if (!cell) continue
            for (let j = 0; j < cell.length; j += 3) {
              const d = (cell[j]! - x) ** 2 + (cell[j + 1]! - z) ** 2
              if (d < best) {
                best = d
                area = cell[j + 2]!
              }
            }
          }
        }
      }
      if (area) fills.push([g, i, area])
    }
  }
  for (const [g, i, area] of fills) g.area[i] = area
}
