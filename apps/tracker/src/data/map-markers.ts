/**
 * The map's marker files (contract v1, `refs/map-p2/contract/markers.md` in
 * the playground; gi-cdn builds them): their types and readers, marker ids,
 * the floor rule, a grid index over projected points, kind names and search,
 * and counts. Pure: no fetch (that is map-marker-data.ts), no Vue.
 *
 * Every reader follows the contract's rules: unknown keys and kind fields are
 * ignored, a kind of an unknown group is left out, points of an unknown kind
 * are skipped, a file with `v` above 1 or anything malformed reads as null.
 * A reader never throws.
 */
import { foldText } from './map-model'

/** The contract version these readers understand. */
export const MARKER_FORMAT = 1

/** A marker's public id = MARKER_ID_BASE + its number (the index's `idBase`, fixed in v1). */
export const MARKER_ID_BASE = 1_000_000_000

/** Ids stay within a signed 32-bit integer (the comment routes refuse larger). */
const MAX_ID = 0x7fffffff

/** A kind's `fit` when the file has none. */
export const DEFAULT_MARKER_FIT = 0.72

/** The largest `fit` read (gi-cdn's build clamps to 0.6..1.15; an icon's box may pass the head). */
export const MAX_MARKER_FIT = 1.5

// ---- types ----------------------------------------------------------------------------------

/** One map's entry in index.json: its scene and, per group with points, the count and file size. */
export interface MarkerMapEntry {
  scene: number
  groups: Record<string, { n: number; bytes: number }>
}

/** `markers/index.json`: which revision is live. */
export interface MarkerIndex {
  rev: string
  built: string
  idBase: number
  /** Site languages that have a names file (`en` always reads). */
  langs: string[]
  /** By game data's map id. */
  maps: Record<string, MarkerMapEntry>
}

/** One kind of kinds.json. */
export interface MarkerKind {
  id: number
  group: string
  ref: string
  icon?: string
  /** `'g'`: always gi-cdn's `ui/<icon>.webp`; absent: resolved like any game image. */
  host?: 'g'
  /** Share of the pin head the icon's box takes, in (0, MAX_MARKER_FIT] (DEFAULT_MARKER_FIT when the file has none). */
  fit: number
  /** 1..4 on the tiered chest kinds only. */
  tier?: number
  /** A portrait cropped to a circle. */
  round: boolean
  /** Points over all maps. */
  n: number
}

/** `markers/<rev>/kinds.json`. */
export interface MarkerKinds {
  /** Every group key, in menu order. */
  groups: string[]
  kinds: MarkerKind[]
  byId: Map<number, MarkerKind>
}

/** A names table: kind id to its name in one language (or one merged over English). */
export interface MarkerNames {
  kinds: Map<number, string>
}

/**
 * One map's points of one group, as columns of equal length: `n` the marker
 * number, `kind` its kind id, `x`/`z` game units, `floor` and `area` as the file has them.
 */
export interface MarkerGroup {
  length: number
  n: Int32Array
  kind: Uint16Array
  x: Float32Array
  z: Float32Array
  floor: Int32Array
  area: Int32Array
}

/** Columns for `length` points; throws when the given columns' lengths differ from it. */
export function markerGroup(
  length: number,
  columns: Partial<Omit<MarkerGroup, 'length'>> = {},
): MarkerGroup {
  const group: MarkerGroup = {
    length,
    n: columns.n ?? new Int32Array(length),
    kind: columns.kind ?? new Uint16Array(length),
    x: columns.x ?? new Float32Array(length),
    z: columns.z ?? new Float32Array(length),
    floor: columns.floor ?? new Int32Array(length),
    area: columns.area ?? new Int32Array(length),
  }
  for (const column of [group.n, group.kind, group.x, group.z, group.floor, group.area]) {
    if (column.length !== length) throw new Error('Marker columns of different lengths')
  }
  return group
}

// ---- readers --------------------------------------------------------------------------------

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isInt = (value: unknown): value is number => Number.isInteger(value)

const isCount = (value: unknown): value is number => isInt(value) && value >= 0

/** The file's own `v`: true when this reader understands it. */
const readable = (file: Json): boolean => isInt(file.v) && file.v >= 1 && file.v <= MARKER_FORMAT

/** index.json, or null when malformed, of a newer format, or with another id base. */
export function parseMarkerIndex(json: unknown): MarkerIndex | null {
  if (!isObject(json) || !readable(json)) return null
  const { rev, built, idBase, langs, maps } = json
  if (typeof rev !== 'string' || !/^[0-9a-f]{8}$/.test(rev)) return null
  if (built !== undefined && typeof built !== 'string') return null
  if (idBase !== MARKER_ID_BASE) return null
  if (!Array.isArray(langs) || !langs.every((l) => typeof l === 'string')) return null
  if (!isObject(maps)) return null
  // Lookups by any map or group key (`toString`, `__proto__`) find nothing they weren't given.
  const out: Record<string, MarkerMapEntry> = Object.create(null)
  for (const [id, entry] of Object.entries(maps)) {
    if (id === '__proto__') continue
    if (!isObject(entry) || !isInt(entry.scene) || !isObject(entry.groups)) return null
    const groups: MarkerMapEntry['groups'] = Object.create(null)
    for (const [group, g] of Object.entries(entry.groups)) {
      if (group === '__proto__') continue
      if (!isObject(g) || !isCount(g.n) || !isCount(g.bytes)) return null
      groups[group] = { n: g.n, bytes: g.bytes }
    }
    out[id] = { scene: entry.scene, groups }
  }
  return { rev, built: built ?? '', idBase, langs: [...langs] as string[], maps: out }
}

/** kinds.json, or null when malformed or of a newer format. Kinds of a group not in `groups` are left out. */
export function parseMarkerKinds(json: unknown): MarkerKinds | null {
  if (!isObject(json) || !readable(json)) return null
  const { groups, kinds } = json
  if (!Array.isArray(groups) || !groups.every((g) => typeof g === 'string')) return null
  if (!Array.isArray(kinds)) return null
  const known = new Set(groups as string[])
  const list: MarkerKind[] = []
  const byId = new Map<number, MarkerKind>()
  for (const k of kinds) {
    if (!isObject(k)) return null
    const { id, group, ref, icon, host, fit, tier, round, n } = k
    if (!isInt(id) || id < 1 || id > 0xffff || byId.has(id)) return null
    if (typeof group !== 'string' || typeof ref !== 'string' || !isCount(n)) return null
    if (icon !== undefined && typeof icon !== 'string') return null
    if (!known.has(group)) continue
    const kind: MarkerKind = {
      id,
      group,
      ref,
      fit: typeof fit === 'number' && fit > 0 && fit <= MAX_MARKER_FIT ? fit : DEFAULT_MARKER_FIT,
      round: round === true,
      n,
    }
    if (icon) kind.icon = icon
    if (host === 'g') kind.host = 'g'
    if (isInt(tier) && tier >= 1 && tier <= 4) kind.tier = tier
    list.push(kind)
    byId.set(id, kind)
  }
  return { groups: [...groups] as string[], kinds: list, byId }
}

/** names-<lang>.json, or null when malformed or of a newer format. Keys that aren't kind ids are ignored. */
export function parseMarkerNames(json: unknown): MarkerNames | null {
  if (!isObject(json) || !readable(json) || !isObject(json.kinds)) return null
  const kinds = new Map<number, string>()
  for (const [key, name] of Object.entries(json.kinds)) {
    if (!/^[1-9]\d{0,4}$/.test(key)) continue
    if (typeof name !== 'string') return null
    kinds.set(Number(key), name)
  }
  return { kinds }
}

/** `own` over `english`: a kind `own` lacks keeps its English name. */
export function mergeMarkerNames(own: MarkerNames, english: MarkerNames): MarkerNames {
  const kinds = new Map(english.kinds)
  for (const [id, name] of own.kinds) kinds.set(id, name)
  return { kinds }
}

/** Integers per point in a group file: n, kind, x10, z10, floor, area. */
const STRIDE = 6

/**
 * `<map>/<group>.json`, or null when malformed or of a newer format, or when
 * its marker numbers are not strictly ascending (the contract sorts them;
 * `findMarker` searches by halves). Points whose kind `kinds` does not know
 * are skipped.
 */
export function parseMarkerPoints(json: unknown, kinds: MarkerKinds): MarkerGroup | null {
  if (!isObject(json) || !readable(json)) return null
  const points = json.points
  if (!Array.isArray(points) || points.length % STRIDE !== 0) return null
  let kept = 0
  let last = 0
  for (let i = 0; i < points.length; i += STRIDE) {
    for (let j = 0; j < STRIDE; j++) if (!isInt(points[i + j])) return null
    const n = points[i] as number
    if (n < 1 || n > MAX_ID - MARKER_ID_BASE || n <= last) return null
    last = n
    if (kinds.byId.has(points[i + 1] as number)) kept++
  }
  const group = markerGroup(kept)
  let at = 0
  for (let i = 0; i < points.length; i += STRIDE) {
    const kind = points[i + 1] as number
    if (!kinds.byId.has(kind)) continue
    group.n[at] = points[i] as number
    group.kind[at] = kind
    group.x[at] = (points[i + 2] as number) / 10
    group.z[at] = (points[i + 3] as number) / 10
    group.floor[at] = points[i + 4] as number
    group.area[at] = points[i + 5] as number
    at++
  }
  return group
}

// ---- ids ------------------------------------------------------------------------------------

/** A marker's public id from its number. */
export const markerId = (n: number): number => MARKER_ID_BASE + n

/** True for a marker's id (game point ids are far below the base). */
export const isMarkerId = (id: number): boolean =>
  Number.isInteger(id) && id > MARKER_ID_BASE && id <= MAX_ID

/** A marker id's number, or null for any other id. */
export const markerNumber = (id: number): number | null =>
  isMarkerId(id) ? id - MARKER_ID_BASE : null

/** A kind's key in the saved map settings (`m<id>`; the game's own kinds are words). */
export const markerKindKey = (id: number): string => `m${id}`

/** The kind id a settings key names, or null when it names none. */
export function markerKindOfKey(key: string): number | null {
  const m = /^m([1-9]\d{0,4})$/.exec(key)
  if (!m) return null
  const id = Number(m[1])
  return id <= 0xffff ? id : null
}

// ---- floors ---------------------------------------------------------------------------------

/**
 * Whether a point on `floor` draws normally (else dimmed as off floor). With
 * the surface shown (`pickedFloor` null) only surface points (0) do; with
 * floor F of group G picked, points on F and points of G whose floor is
 * unknown do. Underground points of no known group (-1) never do.
 */
export function markerOnFloor(
  floor: number,
  pickedFloor: number | null,
  pickedGroup: number | null,
): boolean {
  if (pickedFloor === null) return floor === 0
  return floor === pickedFloor || (pickedGroup !== null && floor === pickedGroup)
}

// ---- grid -----------------------------------------------------------------------------------

/** Grid cell size in picture px at maxZoom (one tile). */
export const MARKER_GRID_CELL = 512

/**
 * Points bucketed into square cells of picture px: cell `c`'s point indices
 * are `items[start[c] .. start[c + 1])`, cells row by row from (`x0`, `y0`).
 */
export interface MarkerGrid {
  cell: number
  x0: number
  y0: number
  cols: number
  rows: number
  start: Int32Array
  items: Int32Array
  px: ArrayLike<number>
  py: ArrayLike<number>
}

/** A grid over projected points (`px[i]`, `py[i]`); points that aren't finite are left out. */
export function buildMarkerGrid(
  px: ArrayLike<number>,
  py: ArrayLike<number>,
  cellPx = MARKER_GRID_CELL,
): MarkerGrid {
  const count = Math.min(px.length, py.length)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i < count; i++) {
    const x = px[i]!
    const y = py[i]!
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  if (minX > maxX) {
    return {
      cell: cellPx,
      x0: 0,
      y0: 0,
      cols: 0,
      rows: 0,
      start: new Int32Array(1),
      items: new Int32Array(0),
      px,
      py,
    }
  }
  const x0 = Math.floor(minX / cellPx) * cellPx
  const y0 = Math.floor(minY / cellPx) * cellPx
  const cols = Math.floor((maxX - x0) / cellPx) + 1
  const rows = Math.floor((maxY - y0) / cellPx) + 1
  const cellOf = new Int32Array(count).fill(-1)
  const start = new Int32Array(cols * rows + 1)
  for (let i = 0; i < count; i++) {
    const x = px[i]!
    const y = py[i]!
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const c = Math.floor((y - y0) / cellPx) * cols + Math.floor((x - x0) / cellPx)
    cellOf[i] = c
    start[c + 1]!++
  }
  for (let c = 0; c < cols * rows; c++) start[c + 1]! += start[c]!
  const fill = start.slice(0, cols * rows)
  const items = new Int32Array(start[cols * rows]!)
  for (let i = 0; i < count; i++) {
    const c = cellOf[i]!
    if (c >= 0) items[fill[c]!++] = i
  }
  return { cell: cellPx, x0, y0, cols, rows, start, items, px, py }
}

/**
 * Calls `cb(i)` for every point inside the rectangle (edges included), each
 * once, in no set order. Allocates nothing.
 */
export function forEachInView(
  grid: MarkerGrid,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  cb: (index: number) => void,
): void {
  if (!(x0 <= x1 && y0 <= y1) || grid.cols === 0) return
  const c0 = Math.max(0, Math.floor((x0 - grid.x0) / grid.cell))
  const c1 = Math.min(grid.cols - 1, Math.floor((x1 - grid.x0) / grid.cell))
  const r0 = Math.max(0, Math.floor((y0 - grid.y0) / grid.cell))
  const r1 = Math.min(grid.rows - 1, Math.floor((y1 - grid.y0) / grid.cell))
  const { start, items, px, py } = grid
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const cell = r * grid.cols + c
      for (let k = start[cell]!, end = start[cell + 1]!; k < end; k++) {
        const i = items[k]!
        const x = px[i]!
        const y = py[i]!
        if (x >= x0 && x <= x1 && y >= y0 && y <= y1) cb(i)
      }
    }
  }
}

// ---- names and search -----------------------------------------------------------------------

/** A kind's shown name: the table's, else `fallback`. */
export function markerKindName(kind: MarkerKind, names: MarkerNames, fallback: string): string {
  return names.kinds.get(kind.id) || fallback
}

/** Folded names, made once per names table. */
const folded = new WeakMap<MarkerNames, Map<number, string>>()

function foldedNames(names: MarkerNames): Map<number, string> {
  let found = folded.get(names)
  if (!found) {
    found = new Map()
    for (const [id, name] of names.kinds) found.set(id, foldText(name))
    folded.set(names, found)
  }
  return found
}

/**
 * Kinds whose name holds the query (case and accents folded), names starting
 * with it first, otherwise in the kinds' order; nothing for an empty query.
 */
export function searchMarkerKinds(
  kinds: readonly MarkerKind[],
  names: MarkerNames,
  query: string,
): MarkerKind[] {
  const q = foldText(query)
  if (!q) return []
  const table = foldedNames(names)
  const first: MarkerKind[] = []
  const rest: MarkerKind[] = []
  for (const kind of kinds) {
    const name = table.get(kind.id)
    if (!name) continue
    const at = name.indexOf(q)
    if (at === 0) first.push(kind)
    else if (at > 0) rest.push(kind)
  }
  return [...first, ...rest]
}

// ---- counts ---------------------------------------------------------------------------------

/** Points per kind id in a decoded group. */
export function countByKind(group: MarkerGroup): Map<number, number> {
  const counts = new Map<number, number>()
  for (let i = 0; i < group.length; i++) {
    const kind = group.kind[i]!
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  return counts
}

/**
 * A loose upper bound on any marker number the live files can hold: twice
 * the points over every map and group. Numbers are never reused, so
 * removed markers leave gaps; twice the count leaves room for them while a
 * made-up `?p=` far past it is refused without fetching a file.
 */
export function markerNumberBound(index: MarkerIndex): number {
  let total = 0
  for (const id in index.maps) {
    const groups = index.maps[id]!.groups
    for (const group in groups) total += groups[group]!.n
  }
  return total * 2
}

/** A group's point count on a map from the index (0 when it has no file there). */
export function markerGroupCount(index: MarkerIndex, mapId: string, group: string): number {
  return index.maps[mapId]?.groups[group]?.n ?? 0
}
