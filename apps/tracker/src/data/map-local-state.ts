/**
 * Where the map was on this device (T24, the user's D98): the map, its
 * centre and zoom, the floor picked, the rail's open flyout (desktop) and
 * the phone menu's pick, the region panel folded or not, the region picked
 * last and the selected point. One small record in this browser
 * (`gdt:map:state`), never sent to the server, read back through
 * `decodeMapState` so a value of another build or a hand edit never breaks
 * the page.
 *
 * What the account's `mapView` setting already keeps (the map shown, the
 * kinds switched on, Hide found, Track left, the region filter) is NOT in
 * here: that setting wins, and this record's centre, floor and selected
 * point are used only on the map it was saved on.
 *
 * Pure: the page (components/map/MapPage.vue) reads, writes and throttles.
 */
import { GAME_ZOOM, worldToPx } from './map-model'
import { parsePointId } from './map-page'
import type { MapInfo } from './map-types'

/** The record's key in this browser's storage (`gdt:map:state`, lib/storage.ts). */
export const MAP_STATE_KEY = 'map:state'
/** The record's format; a record of another format is ignored (the default view instead). */
export const MAP_STATE_VERSION = 1
/** The largest record written (JSON characters): a fixed handful of short fields, far below this. */
export const MAP_STATE_MAX_CHARS = 1024
/** The farthest zoom level a record may hold (Teyvat fits at about 62 in a 390 px phone). */
export const MAP_STATE_MAX_LEVEL = 200

export interface MapLocalState {
  /** The map the centre, the floor and the selected point belong to. */
  map: string
  /** The view's centre in game units, and its zoom level (1 in .. 6, farther while the whole map doesn't fit). */
  x: number
  z: number
  level: number
  /** The floor picked (a layer floor id), null for the surface. */
  floor: number | null
  /** The desktop rail's open flyout (a group id or 'search'), null when closed. */
  flyout: string | null
  /** The phone menu's picked group. */
  sheet: string | null
  /** The region panel folded (desktop). */
  folded: boolean
  /** The region card picked last, null for none. */
  region: number | null
  /** The selected point's public id (a built-in point or a marker), null for none. */
  selected: number | null
}

/** A rail pick as saved: 'search' or a group id (the same shape the `mapView` setting takes for categories). */
const PICK = /^[a-z][a-zA-Z0-9]{0,31}$/
/** A map id as saved (map-model.ts MAP_IDS: lowercase words and hyphens). */
const MAP_ID = /^[a-z][a-z0-9-]{0,47}$/

const pick = (value: unknown): string | null =>
  typeof value === 'string' && PICK.test(value) ? value : null
const whole = (value: unknown): number | null =>
  Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : null
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1e7

/**
 * A stored record read back: null unless it is this format with a map id
 * and a finite centre and level; every other field falls back alone (a bad
 * floor reads as the surface, a bad pick as none).
 */
export function decodeMapState(raw: unknown): MapLocalState | null {
  if (!raw || typeof raw !== 'object') return null
  const v = raw as Record<string, unknown>
  if (v.v !== MAP_STATE_VERSION) return null
  if (typeof v.map !== 'string' || !MAP_ID.test(v.map)) return null
  if (!finite(v.x) || !finite(v.z) || !finite(v.level)) return null
  if (v.level < GAME_ZOOM.minLevel || v.level > MAP_STATE_MAX_LEVEL) return null
  return {
    map: v.map,
    x: v.x,
    z: v.z,
    level: v.level,
    floor: whole(v.floor),
    flyout: v.flyout === null ? null : pick(v.flyout),
    sheet: pick(v.sheet),
    folded: v.folded === true,
    region: whole(v.region),
    selected: whole(v.selected),
  }
}

/** Two decimals are far finer than a screen pixel at any zoom. */
const round = (n: number) => Math.round(n * 100) / 100

/**
 * The value to store for a state, or null when it would not read back
 * (`decodeMapState`) or would pass MAP_STATE_MAX_CHARS: nothing is written then.
 */
export function encodeMapState(state: MapLocalState): Record<string, unknown> | null {
  const out = {
    v: MAP_STATE_VERSION,
    map: state.map,
    x: round(state.x),
    z: round(state.z),
    level: round(state.level),
    floor: state.floor,
    flyout: state.flyout,
    sheet: state.sheet,
    folded: state.folded,
    region: state.region,
    selected: state.selected,
  }
  if (!decodeMapState(out)) return null
  return JSON.stringify(out).length <= MAP_STATE_MAX_CHARS ? out : null
}

/**
 * Where the map opens with nothing remembered and no link: Mondstadt, at
 * the game's own spot for the region (MapRegion 4's `x`/`z` in the map
 * data, what its region card centres on) and the zoom picking a region
 * uses (map-page.ts REGION_ZOOM_LEVEL), where the city and its
 * surroundings fill the view.
 */
export const FIRST_OPEN = Object.freeze({ map: 'teyvat', x: 2281.5, z: -867.7, level: 4 })

/** How the page was opened. */
export type MapStart =
  /** A link names a point (`?p=`) or another map (`?m=`): it wins over the remembered state. */
  | { kind: 'link'; point: number | null; map: string | null }
  /** The remembered state (a plain open, or the page's own address after a reload). */
  | { kind: 'restore'; state: MapLocalState }
  /** Nothing remembered and no link. */
  | { kind: 'plain' }

/**
 * What wins at the open. A link that names a point or a map wins, except
 * when it is the address the page itself wrote for the remembered state
 * (the page keeps `?m=<map>&p=<selected>` in the address, so a reload is
 * not a link): then, and on a plain open, the remembered state; else the
 * default.
 */
export function mapStart(
  query: { m?: unknown; p?: unknown },
  saved: MapLocalState | null,
): MapStart {
  const point = parsePointId(query.p)
  const m = Array.isArray(query.m) ? query.m[0] : query.m
  const map = typeof m === 'string' && m ? m : null
  if (point === null && map === null)
    return saved ? { kind: 'restore', state: saved } : { kind: 'plain' }
  if (
    saved &&
    (map === null || map === saved.map) &&
    (point === null || point === saved.selected)
  ) {
    return { kind: 'restore', state: saved }
  }
  return { kind: 'link', point, map }
}

/** Whether the first-open walk-through may show on this open: not when a link named a point. */
export const startAllowsHelp = (start: MapStart): boolean =>
  !(start.kind === 'link' && start.point !== null)

/**
 * The view to open `map` at: the remembered centre and zoom when they are
 * this map's and on it (a centre off the map's picture is ignored), else
 * Mondstadt on Teyvat when nothing is remembered or the remembered view is
 * unusable; null = the canvas's own default (the middle of the map's points).
 * A link to a point centres on it itself (null here); a link naming only a
 * map opens that map as a plain open would.
 */
export function startView(
  start: MapStart,
  map: Pick<MapInfo, 'id' | 'width' | 'height' | 'xOrigin' | 'zOrigin' | 'ppu'>,
): { x: number; z: number; level: number } | null {
  if (start.kind === 'restore' && start.state.map === map.id) {
    const { x, z, level } = start.state
    const at = worldToPx(map as MapInfo, x, z)
    if (at.px >= 0 && at.px <= map.width && at.py >= 0 && at.py <= map.height) {
      return { x, z, level }
    }
  }
  if (start.kind === 'link' && start.point !== null) return null
  return map.id === FIRST_OPEN.map
    ? { x: FIRST_OPEN.x, z: FIRST_OPEN.z, level: FIRST_OPEN.level }
    : null
}

/** The remembered state that applies on `mapId` (its centre, floor and point), or null. */
export const stateOn = (start: MapStart, mapId: string): MapLocalState | null =>
  start.kind === 'restore' && start.state.map === mapId ? start.state : null
