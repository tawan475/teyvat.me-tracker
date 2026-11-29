/**
 * The map section's types, copied from the frozen contract
 * (E:/gdt-playground/refs/map-p1/contract/map-data.md, `@gdt/game-data/map`).
 * Game data does not ship them yet.
 * TODO(T4): import these from `@gdt/game-data/map` and delete this file.
 */

export interface MapInfo {
  /** Slug: 'teyvat', 'enkanomiya', 'chasm', 'sea-of-bygone-eras', 'ancient-sacred-mountain', 'frost-moon', 'temple-of-space'. */
  id: string
  scene: number
  /** Tile revision on gi-cdn: map/<id>/<rev>/tiles/<z>/<x>/<y>.webp */
  rev: string
  /** 512 */
  tile: number
  /** Finest native zoom level. */
  maxZoom: number
  /** Px per game unit at maxZoom. */
  ppu: number
  /** Game x at pixel row 0. */
  xOrigin: number
  /** Game z at pixel column 0. */
  zOrigin: number
  /** Px at maxZoom. */
  width: number
  height: number
  /** HoYoLAB map: hx = -s*z + a, hy = -s*x + b */
  hoyolab?: { mapId: number; a: number; b: number; s: number }
}

/** Append-only. */
export type PointKind = 'waypoint' | 'statue' | 'domain'

export interface MapPoint {
  /** scene * 100000 + point (same ids as collections' scenePoints). */
  id: number
  scene: number
  point: number
  kind: PointKind
  /** Game units, 1 decimal. */
  x: number
  y: number
  z: number
  /** WorldArea LEVEL_1 id (areaID1, same as collections' scenePoints.area), 0 if none. */
  area: number
  /** MapLayerFloor id, 0 = surface. */
  floor: number
  /** Bit 0 hiddenUntilUnlocked, bit 1 underwater. */
  flags: number
}

export interface MapRegion {
  id: number
  group: number
  sort: number
  scenes: number[]
  x: number
  z: number
  point: number
}

export interface LayerGroup {
  id: number
  scene: number
  defaultFloor: number
  area: number
  x0: number
  z0: number
  x1: number
  z1: number
  floors: number[]
}

/** One built picture layer of a floor: its centre and size in game units. */
export interface FloorPicture {
  layer: number
  x: number
  z: number
  w: number
  h: number
}

export interface LayerFloor {
  id: number
  group: number
  level: number
  /** Every built picture layer of the floor, in layer order (drawn in that order). */
  pictures?: FloorPicture[]
}

export interface FloorShape {
  floor: number
  polys: { y0: number; y1: number; pts: [number, number][] }[]
}

export interface MapText {
  maps: Record<string, string>
  regions: Record<string, string>
  floors: Record<string, string>
  points: Record<string, string>
  labels: { waypoint: string; statue: string; domain: string }
}

/** What `loadMap()` answers. */
export interface MapData {
  maps: MapInfo[]
  points: MapPoint[]
  regions: MapRegion[]
  groups: LayerGroup[]
  floors: LayerFloor[]
}
