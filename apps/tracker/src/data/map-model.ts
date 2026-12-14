/**
 * The interactive map's pure model (docs/plans/interactive-map.md, phase 1):
 * projection, the game's zoom, which tiles to draw, the account's point
 * states, the floor group in view, the HoYoLAB link, search and the saved
 * filters. No Vue, no fetch: the renderer and the page build on this.
 *
 * The zoom and tile logic is ported from the playground's renderer
 * (E:/gdt-playground/map/site/index.html, `GAME`, `scaleFor`/`kFor`, `draw`,
 * `tileExists`, `updateLayers`), whose numbers were measured on recordings
 * of the game.
 */
import type { GiExploration } from '@gdt/shared'
import {
  MAX_MAP_AREAS,
  MAX_MAP_HIDE_FOUND,
  MAX_MAP_KINDS,
  MAX_MAP_TRACK,
  type SiteLanguage,
} from '@gdt/shared/settings'
import { FLOOR_REV, MAP_HOST } from './map-host'
import type {
  FloorPicture,
  LayerFloor,
  LayerGroup,
  MapInfo,
  MapPoint,
  MapText,
  PointKind,
} from './map-types'

// ---- projection -----------------------------------------------------------------------------

/**
 * Game units to picture px at the map's finest zoom (maxZoom). Screen right
 * is −z, up is +x: px = (zOrigin − z)·ppu, py = (xOrigin − x)·ppu.
 */
export function worldToPx(map: MapInfo, x: number, z: number): { px: number; py: number } {
  return { px: (map.zOrigin - z) * map.ppu, py: (map.xOrigin - x) * map.ppu }
}

/** Picture px at maxZoom back to game units. */
export function pxToWorld(map: MapInfo, px: number, py: number): { x: number; z: number } {
  return { x: map.xOrigin - py / map.ppu, z: map.zOrigin - px / map.ppu }
}

// ---- the game's zoom ------------------------------------------------------------------------

/**
 * How the game's big map zooms. Lengths are the game's UI units (its canvas
 * is 1600 × 900). Measured on a 2560×1440 recording: the zoom sits on levels
 * 1 (in) .. 6 (out), screen px per game unit = 3.118 / level at 1440p; it
 * opens at 3.5; the wheel moves 1/12 level a notch, the +/− buttons one
 * level; the screen centre stays put. scale = 2 / level.
 */
export const GAME_ZOOM = {
  ui: { width: 1600, height: 900 },
  /** UI units per game unit at scale 1 (level 2). */
  pxPerUnitAtScale1: 3.118 / 1.6 / 2,
  /** Scale range [far, near]: levels 6 .. 1 (measured on Teyvat; other maps assumed alike). */
  scale: [2 / 6, 2.0] as const,
  openLevel: 3.5,
  /** Ours: the game stops at 1; the map goes 4x closer (the user, 2026-12-10: rooms of a ruin were too small). */
  minLevel: 0.25,
  /** The game's own closest level. */
  nearLevel: 1,
  maxLevel: 6,
  /** Ours, not the game's 1/12: ten notches cross the game's levels (the user: far too slow). */
  wheelLevelPerNotch: 1 / 2,
  buttonLevelStep: 1,
  /** After a drag the map glides on, speed ×0.84 per 1/30 s. */
  panGlideTau: 0.194,
} as const

/**
 * The most zoomed-out level each kind is shown at: waypoints up to 4.4,
 * Statues and domains at every level (measured).
 */
export const SHOW_POINTS_UP_TO_LEVEL: Record<PointKind, number> = {
  waypoint: 4.4,
  statue: Infinity,
  domain: Infinity,
}

/**
 * Whether a kind is drawn at a zoom level. Past the game's level 6 (out
 * until the whole map fits, D36) no kind is: only the region names (D37).
 */
export function kindShownAt(kind: PointKind, level: number): boolean {
  return level <= Math.min(SHOW_POINTS_UP_TO_LEVEL[kind], GAME_ZOOM.maxLevel) + 1e-6
}

/** Floors (a group in view, the floor picker) only inside the game's own range, up to level 6 (D37). */
export function floorsShownAt(level: number): boolean {
  return level <= GAME_ZOOM.maxLevel + 1e-6
}

/**
 * The farthest level the area names show at (design R1): from the
 * waypoints' level out to about where one nation fills the view, each
 * level-1 area's name; farther out, the region (nation) names. The user
 * (2026-11-30, 2,000 px wide): Fontaine filling the view (about level 12)
 * should show its areas, the whole of Teyvat (about level 40) the nations.
 * Names that would meet are left out (`LabelBoxes`), so the switch no longer
 * has to keep them apart.
 */
export const AREA_LABELS_UP_TO_LEVEL = 18

/**
 * Where the switch sits for a box whose whole map fits at `farthest`
 * (`farthestLevel` with the canvas's `screenUnit`): `AREA_LABELS_UP_TO_LEVEL`, but at most 0.6 of the way
 * out, so a map that fits sooner still shows its nation names when it is
 * all in view (Frost Moon fits at about 20), and never nearer than 7, so
 * the small maps (which stop at 6) keep their area names as before. Teyvat
 * fits at level 27 or farther in every box (about 42 on a desktop, 62 on a
 * 390 px phone), so it switches at 16 to 18.
 */
export function areaLabelsUpTo(farthest: number = Infinity): number {
  return Math.min(AREA_LABELS_UP_TO_LEVEL, Math.max(7, 0.6 * farthest))
}

/** Area names show on the map past the waypoints' level, up to `areaLabelsUpTo(farthest)`. */
export function areaLabelsShownAt(level: number, farthest?: number): boolean {
  return !kindShownAt('waypoint', level) && level <= areaLabelsUpTo(farthest) + 1e-6
}

/** Region names show on the map farther out than the area names (T4, design G2; R1). */
export function regionLabelsShownAt(level: number, farthest?: number): boolean {
  return !kindShownAt('waypoint', level) && !areaLabelsShownAt(level, farthest)
}

/**
 * The map names placed this frame (CSS px boxes: centre, half width, half
 * height), so a name is drawn only where it meets none placed before it
 * with `LABEL_GAP` px between them. Names are offered in a fixed order, so
 * the same ones win every frame. The buffers are reused across frames.
 */
export const LABEL_GAP = 4
/** A map name is broken into lines once it is wider than this many times its font size (the game's look). */
export const LABEL_WRAP_EMS = 10

/**
 * A map name as centred lines no wider than `max`, like the game's map:
 * broken at spaces, or between characters where a part has none (Chinese,
 * Japanese, Thai). A single word wider than `max` stays whole on its line.
 */
export function wrapLabel(name: string, max: number, width: (text: string) => number): string[] {
  if (width(name) <= max) return [name]
  const spaced = name.includes(' ')
  const parts = spaced ? name.split(' ').filter(Boolean) : Array.from(name)
  const joint = spaced ? ' ' : ''
  const lines: string[] = []
  let line = ''
  for (const part of parts) {
    const next = line ? line + joint + part : part
    if (line && width(next) > max) {
      lines.push(line)
      line = part
    } else {
      line = next
    }
  }
  if (line) lines.push(line)
  return lines
}

export class LabelBoxes {
  private x = new Float64Array(32)
  private y = new Float64Array(32)
  private w = new Float64Array(32)
  private h = new Float64Array(32)
  count = 0

  clear(): void {
    this.count = 0
  }

  /** Places the box when it meets none placed already; whether it did. */
  place(x: number, y: number, halfW: number, halfH: number): boolean {
    for (let i = 0; i < this.count; i++) {
      if (
        Math.abs(x - this.x[i]!) < halfW + this.w[i]! + LABEL_GAP &&
        Math.abs(y - this.y[i]!) < halfH + this.h[i]! + LABEL_GAP
      ) {
        return false
      }
    }
    if (this.count === this.x.length) {
      const grow = (a: Float64Array) => {
        const b = new Float64Array(a.length * 2)
        b.set(a)
        return b
      }
      this.x = grow(this.x)
      this.y = grow(this.y)
      this.w = grow(this.w)
      this.h = grow(this.h)
    }
    this.x[this.count] = x
    this.y[this.count] = y
    this.w[this.count] = halfW
    this.h[this.count] = halfH
    this.count++
    return true
  }
}

/** The slider (0 = far, 1 = near) moves 1 / scale linearly between the map's limits. */
export function scaleFor(slider: number): number {
  const [lo, hi] = GAME_ZOOM.scale
  return 1 / (1 / hi + (1 / lo - 1 / hi) * (1 - slider))
}

export function sliderFor(scale: number): number {
  const [lo, hi] = GAME_ZOOM.scale
  return 1 - (1 / scale - 1 / hi) / (1 / lo - 1 / hi)
}

export const levelForScale = (scale: number): number => 2 / scale
export const scaleForLevel = (level: number): number => 2 / level

/**
 * The view centre (maxZoom px) kept on the map. Past the game's level 6
 * (zoomed out to see the whole map, D36), on an axis where the whole map
 * fits in the box the map is kept wholly inside the box instead (at the
 * farthest level that leaves it centred, all of it in view). Inside 1..6
 * the centre only stays on the map, as before.
 */
export function keepOnMap(
  map: Pick<MapInfo, 'width' | 'height'>,
  view: { cx: number; cy: number; k: number; width: number; height: number; level: number },
): { cx: number; cy: number } {
  const far = view.level > GAME_ZOOM.maxLevel && view.k > 0
  const axis = (c: number, size: number, box: number) => {
    if (!far || size * view.k > box + 1e-6) return Math.min(size, Math.max(0, c))
    const half = box / 2 / view.k
    // Rounding at the exact fit can leave the range empty: the middle then.
    return size - half > half ? size / 2 : Math.min(half, Math.max(size - half, c))
  }
  return { cx: axis(view.cx, map.width, view.width), cy: axis(view.cy, map.height, view.height) }
}

/** A level inside 1 .. `max` (the game's 6 unless the view's own farthest level is given). */
export function clampLevel(level: number, max: number = GAME_ZOOM.maxLevel): number {
  return Math.min(Math.max(GAME_ZOOM.maxLevel, max), Math.max(GAME_ZOOM.minLevel, level))
}

/**
 * CSS px per UI unit for a stage of this size: the game lays its 1600 × 900
 * canvas into the largest 16:9 box that fits.
 */
export function uiUnit(width: number, height: number): number {
  const stageWidth = Math.min(width, (height * 16) / 9)
  return (stageWidth * 9) / 16 / GAME_ZOOM.ui.height
}

/** CSS px per maxZoom picture px at a map scale (`kFor`), for `unit` CSS px per UI unit. */
export function kFor(map: MapInfo, scale: number, unit: number): number {
  return (GAME_ZOOM.pxPerUnitAtScale1 * scale * unit) / map.ppu
}

/** `kFor` at a zoom level (1 in .. 6 out). */
export function kForLevel(map: MapInfo, level: number, unit: number): number {
  return kFor(map, scaleForLevel(level), unit)
}

/**
 * Past the game's level 6 (D36) a zoom step multiplies the level instead of
 * adding to it, so the far end (about 45 on Teyvat in a 1366 px window) is
 * a few button presses away, not forty: one step there is e^(1/2) ≈ 1.65×.
 * Inside 1..6 a step is the game's own.
 */
export const FAR_STEPS_PER_E = 2

/** A level as a position on the zoom's steps (the same number up to 6). */
export function levelStop(level: number): number {
  const far = GAME_ZOOM.maxLevel
  const near = GAME_ZOOM.nearLevel
  if (level < near) return near + FAR_STEPS_PER_E * Math.log(level / near)
  return level <= far ? level : far + FAR_STEPS_PER_E * Math.log(level / far)
}

/** `levelStop` back to a level. */
export function stopLevel(stop: number): number {
  const far = GAME_ZOOM.maxLevel
  const near = GAME_ZOOM.nearLevel
  if (stop < near) return near * Math.exp((stop - near) / FAR_STEPS_PER_E)
  return stop <= far ? stop : far * Math.exp((stop - far) / FAR_STEPS_PER_E)
}

/** A level moved by `delta` zoom steps (wheel notches, buttons, keys); never nearer than `minLevel`. Nearer than the game's level 1 a step multiplies, like past 6. */
export function stepLevel(level: number, delta: number): number {
  return Math.max(GAME_ZOOM.minLevel, stopLevel(levelStop(level) + delta))
}

/**
 * The farthest level for a box of `width` × `height` CSS px: the level at
 * which the whole map fits in it (D36), or the game's 6 when the map
 * already fits there. The game's levels 1-6 stay as they are inside it.
 */
export function farthestLevel(map: MapInfo, width: number, height: number, unit: number): number {
  if (!(width > 0) || !(height > 0)) return GAME_ZOOM.maxLevel
  // k is inversely proportional to the level: the map is width · k(1) / level px wide.
  const k1 = kForLevel(map, 1, unit)
  return Math.max(GAME_ZOOM.maxLevel, (map.width * k1) / width, (map.height * k1) / height)
}

// ---- tiles ----------------------------------------------------------------------------------

/** What the renderer looks at: the centre in maxZoom px, the box in CSS px. */
export interface MapView {
  cx: number
  cy: number
  /** CSS px per maxZoom px. */
  k: number
  width: number
  height: number
  dpr: number
}

/** The view with its centre kept on the map (0..width, 0..height in maxZoom px). */
export function clampView<V extends Pick<MapView, 'cx' | 'cy'>>(map: MapInfo, view: V): V {
  const cx = Math.min(map.width, Math.max(0, view.cx))
  const cy = Math.min(map.height, Math.max(0, view.cy))
  return cx === view.cx && cy === view.cy ? view : { ...view, cx, cy }
}

/** The level whose pixels are at least as fine as the screen's, clamped to 0..maxZoom. */
export function tileLevel(map: MapInfo, k: number, dpr: number): number {
  const z = map.maxZoom + Math.ceil(Math.log2(k * dpr) - 0.2)
  return Math.max(0, Math.min(map.maxZoom, z))
}

/** The map's `index.json`: which tiles exist, at every level. */
export interface TileIndex {
  /** The map it was built for: a renderer ignores an index of another map. */
  readonly mapId: string
  has(z: number, x: number, y: number): boolean
}

/**
 * Builds the index from `index.json`'s top-zoom tiles (`"c,r"`). A tile at
 * a coarser level exists when any top tile under it does. Keys outside the
 * map's top-zoom columns and rows are ignored. Build it once per map and
 * index file: `visibleTiles` reads it every frame.
 */
export function tileIndex(map: MapInfo, keys: Iterable<string>): TileIndex {
  const levels: Set<string>[] = []
  const top = new Set<string>()
  const cols = Math.ceil(map.width / map.tile)
  const rows = Math.ceil(map.height / map.tile)
  for (const key of keys) {
    const m = /^(\d+),(\d+)$/.exec(key)
    if (!m) continue
    const c = Number(m[1])
    const r = Number(m[2])
    if (c < cols && r < rows) top.add(`${c},${r}`)
  }
  levels[map.maxZoom] = top
  for (let z = map.maxZoom - 1; z >= 0; z--) {
    const set = new Set<string>()
    for (const key of levels[z + 1]!) {
      const [c, r] = key.split(',').map(Number) as [number, number]
      set.add(`${c >> 1},${r >> 1}`)
    }
    levels[z] = set
  }
  return {
    mapId: map.id,
    has: (z, x, y) =>
      Number.isInteger(z) &&
      z >= 0 &&
      z <= map.maxZoom &&
      x >= 0 &&
      y >= 0 &&
      levels[z]!.has(`${x},${y}`),
  }
}

export interface TileRef {
  z: number
  x: number
  y: number
}

/** Where a tile lands on screen (CSS px; already overlapped a hair so seams never show). */
export interface PlacedTile extends TileRef {
  dx: number
  dy: number
  size: number
}

/** A piece of an ancestor tile to draw while the tile itself is not loaded. */
export interface TileFallback extends TileRef {
  /** Start loading it if it isn't (the two nearest ancestors and levels 0..2). */
  load: boolean
  /** The piece of the ancestor's picture, in its own px. */
  sx: number
  sy: number
  sw: number
}

export interface DrawTile extends PlacedTile {
  /** Nearest first: draw the first one loaded. Built on first read (only tiles not loaded need it). */
  readonly fallbacks: TileFallback[]
  /** The next level's tiles under this one that exist: drawn on top if already loaded. Built on first read. */
  readonly children: PlacedTile[]
}

/** A visible tile whose fallbacks and children are worked out only when read (once). */
class LazyTile implements DrawTile {
  private f?: TileFallback[]
  private ch?: PlacedTile[]
  constructor(
    readonly z: number,
    readonly x: number,
    readonly y: number,
    readonly dx: number,
    readonly dy: number,
    readonly size: number,
    private readonly map: MapInfo,
    private readonly index: TileIndex,
    private readonly pad: number,
  ) {}

  get fallbacks(): TileFallback[] {
    if (this.f) return this.f
    const { z, x: c, y: r, map, index } = this
    const fallbacks: TileFallback[] = []
    for (let up = 1; up <= z; up++) {
      const pz = z - up
      const ax = c >> up
      const ay = r >> up
      if (!index.has(pz, ax, ay)) continue
      const part = map.tile / (1 << up)
      fallbacks.push({
        z: pz,
        x: ax,
        y: ay,
        load: up <= 2 || pz <= 2,
        sx: (c - (ax << up)) * part,
        sy: (r - (ay << up)) * part,
        sw: part,
      })
    }
    return (this.f = fallbacks)
  }

  get children(): PlacedTile[] {
    if (this.ch) return this.ch
    const { z, x: c, y: r, map, index, pad } = this
    // The tile's own box, without its overlap.
    const dx = this.dx + pad
    const dy = this.dy + pad
    const ds = this.size - 2 * pad
    const children: PlacedTile[] = []
    if (z < map.maxZoom) {
      for (let i = 0; i < 2; i++) {
        for (let j = 0; j < 2; j++) {
          if (!index.has(z + 1, c * 2 + i, r * 2 + j)) continue
          children.push({
            z: z + 1,
            x: c * 2 + i,
            y: r * 2 + j,
            dx: dx + (i * ds) / 2 - pad,
            dy: dy + (j * ds) / 2 - pad,
            size: ds / 2 + 2 * pad,
          })
        }
      }
    }
    return (this.ch = children)
  }
}

/**
 * The tiles to draw for a view, each with its ancestor fallback list. Never
 * lists a tile the index (made by `tileIndex` for this map) lacks.
 */
export function visibleTiles(
  map: MapInfo,
  view: MapView,
  index: TileIndex,
): { z: number; tiles: DrawTile[] } {
  const { cx, cy, k, width, height, dpr } = view
  const z = tileLevel(map, k, dpr)
  const span = map.tile * 2 ** (map.maxZoom - z) // maxZoom px per tile at z
  const x0 = cx - width / 2 / k
  const y0 = cy - height / 2 / k
  const x1 = cx + width / 2 / k
  const y1 = cy + height / 2 / k
  const sx = (x: number) => (x - cx) * k + width / 2
  const sy = (y: number) => (y - cy) * k + height / 2
  const cols = Math.ceil(map.width / span)
  const rows = Math.ceil(map.height / span)
  const c0 = Math.max(0, Math.floor(x0 / span))
  const c1 = Math.min(cols - 1, Math.floor(x1 / span))
  const r0 = Math.max(0, Math.floor(y0 / span))
  const r1 = Math.min(rows - 1, Math.floor(y1 / span))
  const pad = 0.5 / dpr
  const tiles: DrawTile[] = []
  for (let c = c0; c <= c1; c++) {
    for (let r = r0; r <= r1; r++) {
      if (!index.has(z, c, r)) continue
      const ds = span * k
      tiles.push(
        new LazyTile(
          z,
          c,
          r,
          sx(c * span) - pad,
          sy(r * span) - pad,
          ds + 2 * pad,
          map,
          index,
          pad,
        ),
      )
    }
  }
  return { z, tiles }
}

/** A tile's picture on gi-cdn. */
export function tileUrl(map: MapInfo, z: number, x: number, y: number, host = MAP_HOST): string {
  return `${host}${map.id}/${map.rev}/tiles/${z}/${x}/${y}.webp`
}

/**
 * `tileUrl` memoised per (z, x, y) for one map: the renderer asks for the
 * same tiles every frame. Make a new one per map.
 */
export function tileUrls(
  map: MapInfo,
  host = MAP_HOST,
): (z: number, x: number, y: number) => string {
  const made = new Map<number, string>()
  return (z, x, y) => {
    // x and y stay below 2^20 (a level 2^20 tiles wide is far past any map).
    const key = (z * 1048576 + x) * 1048576 + y
    let url = made.get(key)
    if (url === undefined) made.set(key, (url = tileUrl(map, z, x, y, host)))
    return url
  }
}

/** The map's list of top-zoom tiles that exist. */
export function indexUrl(map: MapInfo, host = MAP_HOST): string {
  return `${host}${map.id}/${map.rev}/index.json`
}

// ---- the account's points -------------------------------------------------------------------

/**
 * unknown = no account, or no exploration in the capture. A scene the
 * capture's exploration lacks is locked (nothing unlocked there yet).
 */
export type PointState = 'unlocked' | 'locked' | 'unknown'

/**
 * Each point's state from the newest capture's `gi_exploration`, whose
 * `scenes[scene].points` holds the unlocked point numbers (as the World
 * page reads them); a scene missing from it has every point locked, like the
 * World page. Pass null when there is no account or the capture left
 * exploration out (gi_off): every point is then unknown.
 */
export function pointStates(
  points: readonly MapPoint[],
  exploration?: GiExploration | null,
): Map<number, PointState> {
  const scenes = exploration?.scenes
  const unlocked = new Map<number, Set<number>>()
  const states = new Map<number, PointState>()
  for (const p of points) {
    if (!scenes) {
      states.set(p.id, 'unknown')
      continue
    }
    let set = unlocked.get(p.scene)
    if (!set) {
      const got = scenes[String(p.scene)]
      unlocked.set(p.scene, (set = new Set(Array.isArray(got?.points) ? got.points : [])))
    }
    states.set(p.id, set.has(p.point) ? 'unlocked' : 'locked')
  }
  return states
}

// ---- floors ---------------------------------------------------------------------------------

/** The floor list shows within this many game units of a group's bounds (the game's 300). */
export const FLOOR_GROUP_NEAR = 300

/**
 * The layer group of the map's scene the view centre is on: the nearest one
 * whose bounds are within 300 units of the centre (a group holding the centre
 * is at distance 0), the smallest of those equally near. So of two
 * neighbours, the one under the middle of the screen wins, not the smaller
 * one whose 300-unit margin also reaches it.
 */
export function floorGroupInView(
  map: MapInfo,
  groups: readonly LayerGroup[],
  view: Pick<MapView, 'cx' | 'cy'>,
): LayerGroup | null {
  const { x, z } = pxToWorld(map, view.cx, view.cy)
  let best: LayerGroup | null = null
  let bestGap = Infinity
  let bestArea = Infinity
  for (const g of groups) {
    if (g.scene !== map.scene) continue
    const lx = Math.min(g.x0, g.x1)
    const hx = Math.max(g.x0, g.x1)
    const lz = Math.min(g.z0, g.z1)
    const hz = Math.max(g.z0, g.z1)
    const dx = Math.max(lx - x, 0, x - hx)
    const dz = Math.max(lz - z, 0, z - hz)
    if (dx > FLOOR_GROUP_NEAR || dz > FLOOR_GROUP_NEAR) continue
    const gap = Math.hypot(dx, dz)
    const area = (hx - lx) * (hz - lz)
    if (gap < bestGap || (gap === bestGap && area < bestArea)) {
      best = g
      bestGap = gap
      bestArea = area
    }
  }
  return best
}

// ---- HoYoLAB --------------------------------------------------------------------------------

const tenth = (v: number) => Math.round(v * 10) / 10 + 0 // + 0 turns −0 into 0

/** A spot on HoYoLAB's map: hx = −s·z + a, hy = −s·x + b. Null when the map has no HoYoLAB twin. */
export function hoyolabCenter(
  map: MapInfo,
  x: number,
  z: number,
): { hx: number; hy: number } | null {
  const h = map.hoyolab
  if (!h) return null
  return { hx: tenth(-h.s * z + h.a), hy: tenth(-h.s * x + h.b) }
}

/** HoYoLAB's `lang` code for each site language (their map speaks all 15). */
export const HOYOLAB_LANGS: Readonly<Record<SiteLanguage, string>> = Object.freeze({
  en: 'en-us',
  'zh-CN': 'zh-cn',
  'zh-TW': 'zh-tw',
  ja: 'ja-jp',
  ko: 'ko-kr',
  es: 'es-es',
  fr: 'fr-fr',
  ru: 'ru-ru',
  th: 'th-th',
  vi: 'vi-vn',
  de: 'de-de',
  id: 'id-id',
  pt: 'pt-pt',
  it: 'it-it',
  tr: 'tr-tr',
})

/** A site language's HoYoLAB code; en-us for anything else. */
export function hoyolabLang(lang: string | null | undefined): string {
  return (
    (lang && Object.hasOwn(HOYOLAB_LANGS, lang) && HOYOLAB_LANGS[lang as SiteLanguage]) || 'en-us'
  )
}

/**
 * "Open on HoYoLAB" for a spot, in the site's language; the one place that
 * builds it. Their map is Leaflet, and `center` is its lat,lng: hy first,
 * then hx (checked in a browser on 2026-11-30: with hx,hy the view landed
 * ~120 units off; with hy,hx the Statue of The Seven at Starfell Lake,
 * point 300007, sat in the middle of the screen).
 */
export function hoyolabLink(
  map: MapInfo,
  x: number,
  z: number,
  lang?: string | null,
): string | null {
  const c = hoyolabCenter(map, x, z)
  if (!c || !map.hoyolab) return null
  return (
    `https://act.hoyolab.com/ys/app/interactive-map/index.html?lang=${hoyolabLang(lang)}` +
    `#/map/${map.hoyolab.mapId}?center=${c.hy.toFixed(1)},${c.hx.toFixed(1)}&zoom=0`
  )
}

// ---- search ---------------------------------------------------------------------------------

/**
 * Case and accent folding (like lib/search.ts, without its locale import);
 * symbols and punctuation become spaces, so "Courtyard—Ruins" reads as two words.
 */
export function foldText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** A point's shown name: its own (domains, Statues), else its kind's label (waypoints). */
export function pointName(point: MapPoint, text: MapText): string {
  return text.points[String(point.id)] || text.labels[point.kind] || ''
}

/** Points whose name holds the query, names starting with it first; nothing for an empty query. */
export function searchPoints(
  points: readonly MapPoint[],
  text: MapText,
  query: string,
): MapPoint[] {
  const q = foldText(query)
  if (!q) return []
  const starts: MapPoint[] = []
  const inside: MapPoint[] = []
  for (const p of points) {
    const name = foldText(pointName(p, text))
    const at = name.indexOf(q)
    if (at === 0) starts.push(p)
    else if (at > 0) inside.push(p)
  }
  return [...starts, ...inside]
}

// ---- saved filters --------------------------------------------------------------------------

/** Every kind, in the menu's order. Append-only like `PointKind`. */
export const POINT_KINDS: readonly PointKind[] = ['waypoint', 'statue', 'domain']

/** Phase 1's maps (Tea Time's world maps, D9). */
export const MAP_IDS: readonly string[] = [
  'teyvat',
  'enkanomiya',
  'chasm',
  'sea-of-bygone-eras',
  'ancient-sacred-mountain',
  'frost-moon',
  'temple-of-space',
]

export interface MapViewSettings {
  map: string
  kinds: PointKind[]
  /** Marker kind ids switched on (saved as `m<id>` in `kinds`), in the order switched on; ids this build's kinds lack stay. */
  markers: number[]
  /**
   * The categories Hide found is on in (the menu's group ids: 'teleports',
   * 'chests', 'oculi'…, see MAP_CATEGORIES), in the order switched on; ids
   * this build doesn't know stay (a newer build's) and hide nothing here.
   */
  hideFoundIn: string[]
  /**
   * The categories Track left is on in (the same ids as `hideFoundIn`), in
   * the order switched on; ids this build doesn't know stay and track nothing.
   */
  trackIn: string[]
  /** The region filter's level-1 area ids, in the order picked; empty = no filter. */
  areas: number[]
  /** The saved view's format: MAP_VIEW_FORMAT once the default marker kinds were added, else 0. */
  v: number
}

/** The saved view's format once the default marker kinds were added to it (map-p2). */
export const MAP_VIEW_FORMAT = 2

/** A marker kind's saved key, `m<id>` (map-markers.ts `markerKindKey`), read back. */
const MARKER_KEY = /^m([1-9]\d{0,4})$/

/** The marker kind id a saved key names, or null. */
function markerOfKey(key: unknown): number | null {
  if (typeof key !== 'string') return null
  const m = MARKER_KEY.exec(key)
  const id = m ? Number(m[1]) : 0
  return id >= 1 && id <= 0xffff ? id : null
}

/** Frozen all the way down: copy `kinds` before changing it. */
export const DEFAULT_MAP_VIEW_SETTINGS: Readonly<
  Omit<MapViewSettings, 'kinds' | 'markers' | 'hideFoundIn' | 'trackIn' | 'areas'> & {
    kinds: readonly PointKind[]
    markers: readonly number[]
    hideFoundIn: readonly string[]
    trackIn: readonly string[]
    areas: readonly number[]
  }
> = Object.freeze({
  map: 'teyvat',
  kinds: Object.freeze([...POINT_KINDS]),
  markers: Object.freeze([] as number[]),
  hideFoundIn: Object.freeze([] as string[]),
  trackIn: Object.freeze([] as string[]),
  areas: Object.freeze([] as number[]),
  v: 0,
})

/**
 * Every category Hide found can be on in, as this build knows them: the
 * built-in points' group (map-page.ts MAP_GROUPS: 'teleports' = waypoints,
 * statues, domains) and the marker groups (kinds.json's `group`, the words
 * the locales have under `map.group`). The ids are names, not numbers, so
 * they stay the same across marker data revisions. An older view's
 * `hideFound: true` (no list) reads as all of these.
 */
export const MAP_CATEGORIES: readonly string[] = Object.freeze([
  'teleports',
  'chests',
  'puzzles',
  'oculi',
  'collectibles',
  'enemies',
  'animals',
  'specialties',
  'ores',
  'materials',
  'wood',
  'fishing',
  'landmarks',
  'other',
])

/** A category id the `mapView` setting takes (the server's own check, @gdt/shared api.ts). */
const SAVED_CATEGORY = /^[a-z][a-zA-Z0-9]{0,31}$/

/**
 * The saved per-category Hide found: the list when there is one (each id
 * once, in its order, at most MAX_MAP_HIDE_FOUND; ids this build doesn't
 * know stay); without one, an older build's `hideFound` (true = every
 * category in MAP_CATEGORIES, false = none).
 */
export function hideFoundCategories(value: Record<string, unknown>): string[] {
  const list = value.hideFoundIn
  if (Array.isArray(list)) return categoryList(list, MAX_MAP_HIDE_FOUND)
  return value.hideFound === true ? [...MAP_CATEGORIES] : []
}

/** Category ids as saved: each once, in their order, at most `cap`; ids this build doesn't know stay. */
function categoryList(list: readonly unknown[], cap: number): string[] {
  const out: string[] = []
  for (const id of list) {
    if (out.length >= cap) break
    if (typeof id !== 'string' || !SAVED_CATEGORY.test(id) || out.includes(id)) continue
    out.push(id)
  }
  return out
}

/**
 * The saved Track left categories (`trackIn`): as `hideFoundIn` (each id
 * once, in its order, at most MAX_MAP_TRACK, ids this build doesn't know
 * kept); absent or not a list = none (no older flag to read).
 */
export function trackCategories(value: Record<string, unknown>): string[] {
  return Array.isArray(value.trackIn) ? categoryList(value.trackIn, MAX_MAP_TRACK) : []
}

/** Hide found switched on or off in one category: added at the end, or taken out. */
export function toggleHideFound(list: readonly string[], category: string): string[] {
  return list.includes(category) ? list.filter((id) => id !== category) : [...list, category]
}

/**
 * The saved region filter's area ids: positive whole numbers, each once,
 * in their order, at most `MAX_MAP_AREAS` (the server's own check). Ids
 * this build's data doesn't have stay (a newer build's areas, L2).
 */
export function mapAreaIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return []
  const out: number[] = []
  for (const id of raw) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || out.includes(id)) continue
    out.push(id)
    if (out.length >= MAX_MAP_AREAS) break
  }
  return out
}

/**
 * Reads saved filters of any age: unknown maps fall back to the default,
 * unknown kinds are dropped (kinds keep the menu's order, no repeats; an
 * empty list stays empty: the visitor turned every kind off); marker kinds
 * (`m<id>`) go to `markers` in their order, each once, known to this
 * build's kinds or not; the region filter's areas through `mapAreaIds`
 * (none when absent); Hide found's categories through `hideFoundCategories`,
 * Track left's through `trackCategories`; `v` a positive whole number, else 0.
 */
export function normalizeMapViewSettings(
  raw: unknown,
  maps: readonly string[] = MAP_IDS,
): MapViewSettings {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const fallbackMap = maps.includes(DEFAULT_MAP_VIEW_SETTINGS.map)
    ? DEFAULT_MAP_VIEW_SETTINGS.map
    : (maps[0] ?? DEFAULT_MAP_VIEW_SETTINGS.map)
  const map = typeof value.map === 'string' && maps.includes(value.map) ? value.map : fallbackMap
  const kinds = Array.isArray(value.kinds)
    ? POINT_KINDS.filter((kind) => (value.kinds as unknown[]).includes(kind))
    : [...DEFAULT_MAP_VIEW_SETTINGS.kinds]
  const markers: number[] = []
  if (Array.isArray(value.kinds)) {
    for (const key of value.kinds) {
      const id = markerOfKey(key)
      if (id !== null && !markers.includes(id)) markers.push(id)
    }
  }
  const hideFoundIn = hideFoundCategories(value)
  const trackIn = trackCategories(value)
  const v = Number.isSafeInteger(value.v) && (value.v as number) > 0 ? (value.v as number) : 0
  return { map, kinds, markers, hideFoundIn, trackIn, areas: mapAreaIds(value.areas), v }
}

/**
 * The view with the default marker kinds added, once: `defaults` (kind ids,
 * map-marker-view.ts `defaultMarkerKinds`) go after the kinds already on,
 * and the view is marked MAP_VIEW_FORMAT. What decides is `seen`, the
 * upgrade remembered outside the view (the user setting `mapMarkersSeen`,
 * or this browser's own key): an older build saves the view without `v`,
 * and must not bring back a kind switched off. Null once `seen` is
 * MAP_VIEW_FORMAT or more (nothing to save).
 */
export function upgradeMapView(
  view: MapViewSettings,
  defaults: readonly number[],
  seen: number,
): MapViewSettings | null {
  if (seen >= MAP_VIEW_FORMAT) return null
  const markers = [...view.markers]
  for (const id of defaults) if (!markers.includes(id)) markers.push(id)
  return { ...view, markers, v: MAP_VIEW_FORMAT }
}

/** A kind name the `mapView` setting takes (the server's own check, @gdt/shared api.ts). */
const SAVED_KIND = /^[a-z][a-zA-Z0-9]{0,31}$/

/**
 * The value to save for `next` over what was stored (`raw`): the game's
 * kinds, the marker kinds as `m<id>`, then kinds this build doesn't know (a
 * newer build turned them on; D27, L2), while `normalizeMapViewSettings`
 * still leaves them out of use. Only names the server takes, each once, at
 * most MAX_MAP_KINDS; `v` once the view has one.
 */
export function mapViewToSave(next: MapViewSettings, raw: unknown): SavedMapView {
  const known = new Set<string>(POINT_KINDS)
  const kinds: string[] = [...next.kinds]
  for (const id of next.markers) {
    const key = `m${id}`
    if (markerOfKey(key) !== null && !kinds.includes(key)) kinds.push(key)
  }
  const stored = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).kinds : null
  if (Array.isArray(stored)) {
    for (const kind of stored) {
      // Marker kinds are `next.markers`' own: one left out there was switched off.
      if (typeof kind !== 'string' || known.has(kind) || markerOfKey(kind) !== null) continue
      if (!SAVED_KIND.test(kind) || kinds.includes(kind)) continue
      kinds.push(kind)
    }
  }
  const hideFoundIn = hideFoundCategories({ hideFoundIn: next.hideFoundIn })
  const out: SavedMapView = {
    map: next.map,
    kinds: kinds.slice(0, MAX_MAP_KINDS),
    // An older cached build reads only the flag: on while any category hides its found points.
    hideFound: hideFoundIn.length > 0,
    // Always sent, [] for none (merged key by key, like `areas`).
    hideFoundIn,
    // Always sent, [] for none (merged key by key).
    trackIn: trackCategories({ trackIn: next.trackIn }),
    // Always sent, [] for none: the server merges settings objects key by key, so a key left
    // out would keep the filter stored before.
    areas: mapAreaIds(next.areas),
  }
  // Left out while 0: a view not upgraded yet keeps whatever format is stored.
  if (next.v > 0) out.v = next.v
  return out
}

/** The `mapView` setting as saved. */
export interface SavedMapView {
  map: string
  kinds: string[]
  hideFound: boolean
  hideFoundIn: string[]
  trackIn: string[]
  areas: number[]
  v?: number
}

// ---- the canvas renderer's pure parts (components/map/MapCanvas.vue) ------------------------

/** No box's unit goes below this (D21, D26a): marks stay about 20 px, big enough to tap. */
export const MIN_SCREEN_UNIT = 0.55

/**
 * CSS px per UI unit for the map's box. A landscape box is the game's
 * stage (`uiUnit`). A portrait box is read as the game on a phone held
 * sideways (the short side is the stage's 900-unit height). Either way it
 * never goes below `MIN_SCREEN_UNIT`, so marks and the zoom keep a usable
 * size at 390 px and in a narrow landscape box (the plain stage would make
 * a waypoint 8-12 px wide there).
 */
export function screenUnit(width: number, height: number): number {
  return Math.max(MIN_SCREEN_UNIT, height > width ? uiUnit(height, width) : uiUnit(width, height))
}

/** The game's map marks per kind: gi-cdn sprite names and their size in sprite px. */
export const MAP_MARKS: Readonly<
  Record<PointKind, { sprite: string; width: number; height: number }>
> = Object.freeze({
  waypoint: Object.freeze({ sprite: 'UI_MarkTransPoint', width: 68, height: 87 }),
  statue: Object.freeze({ sprite: 'UI_MarkGoddess1', width: 80, height: 96 }),
  domain: Object.freeze({ sprite: 'UI_MarkTower', width: 90, height: 90 }),
})

/** Measured: every mark is drawn at 0.522 UI units per sprite px, centred, whatever the zoom. */
export const MARK_UNITS_PER_SPRITE_PX = 0.835 / 1.6

/** A mark's size on screen (CSS px) for `unit` CSS px per UI unit. */
export function markSize(kind: PointKind, unit: number): { width: number; height: number } {
  const mark = MAP_MARKS[kind]
  const f = MARK_UNITS_PER_SPRITE_PX * unit
  return { width: mark.width * f, height: mark.height * f }
}

/**
 * Each kind fades when the zoom crosses its limit (the game's timing,
 * measured): crossing in it waits 0.2 s then fades in over 0.12 s; crossing
 * out it fades out over 0.09 s at once.
 */
export const POINT_FADE = { showDelayMs: 200, showMs: 120, hideMs: 90 } as const

export interface KindFade {
  want: boolean
  /** When `want` last changed (ms). */
  since: number
  /** When the fade was last stepped (ms). */
  at: number
  alpha: number
}

/** Steps one kind's fade to `now`, in place. Returns true while it is still moving. */
export function stepFade(fade: KindFade, want: boolean, now: number): boolean {
  if (fade.want !== want) {
    fade.want = want
    fade.since = now
  }
  const dt = Math.max(0, now - fade.at)
  fade.at = now
  if (want && now - fade.since >= POINT_FADE.showDelayMs) {
    fade.alpha = Math.min(1, fade.alpha + dt / POINT_FADE.showMs)
  } else if (!want) {
    fade.alpha = Math.max(0, fade.alpha - dt / POINT_FADE.hideMs)
  }
  return (want && fade.alpha < 1) || (!want && fade.alpha > 0)
}

/**
 * A wheel event as whole notches: trackpads send small steps that add up
 * (100 px a notch; lines are 33.3 px, pages 100). `rest` carries what is
 * left to the next event.
 */
export function wheelNotches(
  rest: number,
  deltaY: number,
  deltaMode: number,
): { notches: number; rest: number } {
  const px = deltaMode === 1 ? deltaY * 33.3 : deltaMode === 2 ? deltaY * 100 : deltaY
  const total = rest + px
  const notches = Math.trunc(total / 100)
  return { notches, rest: total - notches * 100 }
}

/**
 * The view centre (maxZoom px) after the zoom goes from `k0` to `k1` CSS px
 * per maxZoom px, keeping the screen point (ax, ay) of a `width` × `height`
 * box still. The box centre as the anchor keeps the centre.
 */
export function zoomAround(
  cx: number,
  cy: number,
  k0: number,
  k1: number,
  ax: number,
  ay: number,
  width: number,
  height: number,
): { cx: number; cy: number } {
  const wx = cx + (ax - width / 2) / k0
  const wy = cy + (ay - height / 2) / k0
  return { cx: wx - (ax - width / 2) / k1, cy: wy - (ay - height / 2) / k1 }
}

/**
 * The map's surface tint while a floor is picked, multiplied over it. Was
 * MultilayerMapUIConfig's 0.565 grey at 0.667 (the surface kept ~71% of its
 * light); the game's own screenshots (Fontaine, 7.2, 2026-12-14) show it far
 * darker and a little blue: the surface keeps ~28-36% (green land reads
 * about rgb(18, 32, 30)), so a dark slate at 0.85 (1.21.26, the user's ask).
 */
export const FLOOR_DIM = { color: 'rgb(40, 48, 64)', alpha: 0.85 } as const

/**
 * The floors drawn with a picked one (1.21.26, the user's ask: "for inter
 * connected layers display all of them"): the picked floor first, then every
 * other floor of its group and every floor of the groups linked with it (game
 * data `links`, read either way round: the game lists some links one way
 * only), nearest level first. The game draws those others dimmer under the
 * picked one (Within Elynas B2 under B1: ~60% of its brightness on a 7.2
 * screenshot); a click on one picks it. Empty for the surface.
 */
export function shownFloors(
  picked: number | null,
  groups: readonly Pick<LayerGroup, 'id' | 'floors' | 'links'>[],
  floors: readonly Pick<LayerFloor, 'id' | 'group' | 'level'>[],
): number[] {
  if (picked === null) return []
  const floorById = new Map(floors.map((f) => [f.id, f]))
  const here = floorById.get(picked)
  if (!here) return [picked]
  const linked = new Set<number>([here.group])
  for (const g of groups) {
    if (g.id === here.group) for (const l of g.links ?? []) linked.add(l)
    else if (g.links?.includes(here.group)) linked.add(g.id)
  }
  const others: { id: number; away: number; own: number }[] = []
  for (const g of groups) {
    if (!linked.has(g.id)) continue
    for (const id of g.floors) {
      const f = floorById.get(id)
      if (!f || id === picked) continue
      others.push({ id, away: Math.abs(f.level - here.level), own: g.id === here.group ? 0 : 1 })
    }
  }
  others.sort((a, b) => a.away - b.away || a.own - b.own || a.id - b.id)
  return [picked, ...others.map((o) => o.id)]
}

/** How bright the other floors drawn with a picked one are (`shownFloors`): their pictures' alpha over the dimmed surface. */
export const OTHER_FLOOR_ALPHA = 0.6

/** A floor picture on gi-cdn. */
export function floorPictureUrl(layer: number, host = MAP_HOST, rev = FLOOR_REV): string {
  return `${host}floors/${rev}/${layer}.webp`
}

/** How far a floor picture got: still loading, loaded, or failed. */
export type PictureLoad = 'loading' | 'ok' | 'bad'

/**
 * What to draw for a picked floor: its loaded pictures in layer order (the
 * list's order), and whether its outline stands in. The outline shows only
 * when the floor has no picture at all or every one of them failed; while
 * some still load, the loaded ones are drawn and the outline waits.
 */
export function floorDrawPlan(
  floor: LayerFloor | undefined,
  load: (picture: FloorPicture) => PictureLoad,
): { pictures: FloorPicture[]; outline: boolean } {
  const list = floor?.pictures ?? []
  const pictures: FloorPicture[] = []
  let bad = 0
  for (const p of list) {
    const state = load(p)
    if (state === 'ok') pictures.push(p)
    else if (state === 'bad') bad++
  }
  return { pictures, outline: bad === list.length }
}

/**
 * Where a floor picture lies on the maxZoom picture: `picture` gives its
 * centre in game units and its size in game units (screen-wide w, tall h).
 */
export function floorPictureBox(
  map: MapInfo,
  picture: FloorPicture,
): { px: number; py: number; width: number; height: number } {
  const c = worldToPx(map, picture.x, picture.z)
  const width = picture.w * map.ppu
  const height = picture.h * map.ppu
  return { px: c.px - width / 2, py: c.py - height / 2, width, height }
}

/**
 * The nearest drawn point to (x, y) whose hit radius holds it, from the
 * first `count` entries of parallel arrays (screen x, y, radius, and an id
 * or index); -1 when none. Later entries win a tie (drawn on top).
 */
export function nearestHit(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  radii: ArrayLike<number>,
  ids: ArrayLike<number>,
  count: number,
  x: number,
  y: number,
  minRadius = 0,
): number {
  let best = -1
  let bestD = Infinity
  for (let i = 0; i < count; i++) {
    const dx = xs[i]! - x
    const dy = ys[i]! - y
    const d = dx * dx + dy * dy
    const r = Math.max(radii[i]!, minRadius)
    if (d <= r * r && d <= bestD) {
      best = ids[i]!
      bestD = d
    }
  }
  return best
}

/** Where the view opens on a map, and at which zoom level. */
export interface OpenView {
  cx: number
  cy: number
  level: number
}

/** A centre asked for on a map that is not open yet (`centreOn` with another map's id). */
export interface PendingCentre {
  mapId: string
  x: number
  z: number
  level?: number
  /** CSS px a card covers at the canvas's foot (`centreOn`'s `below`). */
  below?: number
}

/** The share of the canvas's height a card over its foot may cover (the phone sheet's `max-h-[70%]`). */
export const MAX_COVER_SHARE = 0.7

/**
 * How far down (picture px) to move the view's centre so a point centred
 * on lands in the middle of the part of the canvas above a card covering
 * `below` CSS px of its foot (a phone's sheet), at scale `k` (CSS px per
 * picture px) on a canvas `height` CSS px tall. 0 without a card.
 */
export function coverShift(below: number, height: number, k: number): number {
  if (!(below > 0) || !(height > 0) || !(k > 0)) return 0
  return Math.min(below, height * MAX_COVER_SHARE) / 2 / k
}

/**
 * The view a newly opened map starts at. A pending centre for this map wins,
 * at its level if it gave one; else the middle of the map's points (px, py
 * in maxZoom px), or the map's middle when it has none. The level otherwise
 * is `startLevel` (the parent's v-model), clamped to 1 .. `maxLevel` (the
 * box's farthest level, `farthestLevel`; the game's 6 by default).
 */
export function openView(
  map: MapInfo,
  px: ArrayLike<number>,
  py: ArrayLike<number>,
  startLevel: number,
  pending?: PendingCentre | null,
  maxLevel: number = GAME_ZOOM.maxLevel,
): OpenView {
  if (pending && pending.mapId === map.id) {
    const at = worldToPx(map, pending.x, pending.z)
    return { cx: at.px, cy: at.py, level: clampLevel(pending.level ?? startLevel, maxLevel) }
  }
  const level = clampLevel(startLevel, maxLevel)
  if (!px.length) return { cx: map.width / 2, cy: map.height / 2, level }
  let x0 = Infinity
  let x1 = -Infinity
  let y0 = Infinity
  let y1 = -Infinity
  for (let i = 0; i < px.length; i++) {
    x0 = Math.min(x0, px[i]!)
    x1 = Math.max(x1, px[i]!)
    y0 = Math.min(y0, py[i]!)
    y1 = Math.max(y1, py[i]!)
  }
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, level }
}

/** What the canvas reports once the view settles. */
export interface MapViewChange {
  /** Game units at the view centre. */
  x: number
  z: number
  /** Zoom level, 1 (in) .. 6 (out). */
  level: number
}
