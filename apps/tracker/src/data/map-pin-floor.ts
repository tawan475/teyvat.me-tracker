/**
 * The floor a pin made from Teyvat.me Capture's own positions stands on
 * (players' object sightings, the account's own chests no marker took),
 * in the id space of the seed markers' `floor` column (a MapLayerFloor id,
 * 0 the surface), so the badge, the floor picker and opening the pin treat
 * it like a seed marker on that floor. Pure (the tests' project has no DOM):
 * MapPage loads the data (loadMapData, loadMapFloorShapes, the ranges) only
 * once there is such a pin to place.
 */

import { floorAt, floorIndex, type FloorIndex, type FloorPoly } from '@gdt/game-data/map-floor'

/**
 * Game units below the lowest outline of a layer group past which a place
 * inside the group's box is on the group's deepest floor (the outlines end
 * above it; e.g. a time trial far under Beryl Region).
 */
export const BELOW_OUTLINES = 8

interface DeepGroup {
  scene: number
  x0: number
  z0: number
  x1: number
  z1: number
  /** The lowest outline bottom of all the group's floors. */
  bottom: number
  /** The group's deepest floor (lowest level). */
  floor: number
  area: number
}

/** What `pinFloorAt` reads: the game data's floor index and each outlined group's floor bottom. */
export interface PinFloors {
  index: FloorIndex
  deep: DeepGroup[]
}

/** The index `pinFloorAt` reads, from the map data, the floors' outlines and their height ranges. */
export function pinFloors(
  map: {
    groups: readonly {
      id: number
      scene: number
      x0: number
      z0: number
      x1: number
      z1: number
      floors: readonly number[]
    }[]
    floors: readonly { id: number; group: number; level: number }[]
  },
  shapes: readonly { floor: number; polys: readonly FloorPoly[] }[],
  ranges: readonly { floor: number; y0: number; y1: number }[] = [],
): PinFloors {
  const bottoms = new Map<number, number>()
  for (const s of shapes) {
    for (const p of s.polys) bottoms.set(s.floor, Math.min(bottoms.get(s.floor) ?? Infinity, p.y0))
  }
  const deep: DeepGroup[] = []
  for (const g of map.groups) {
    if (!g.x0 && !g.z0 && !g.x1 && !g.z1) continue
    let bottom = Infinity
    for (const f of g.floors) bottom = Math.min(bottom, bottoms.get(f) ?? Infinity)
    if (bottom === Infinity) continue
    let deepest: { id: number; level: number } | undefined
    for (const f of map.floors) {
      if (f.group !== g.id) continue
      if (!deepest || f.level < deepest.level) deepest = f
    }
    if (!deepest) continue
    deep.push({
      scene: g.scene,
      x0: Math.min(g.x0, g.x1),
      x1: Math.max(g.x0, g.x1),
      z0: Math.min(g.z0, g.z1),
      z1: Math.max(g.z0, g.z1),
      bottom,
      floor: deepest.id,
      area: Math.abs((g.x1 - g.x0) * (g.z1 - g.z0)),
    })
  }
  return { index: floorIndex(map, shapes, ranges), deep }
}

/**
 * The floor at (x, y, z) of a scene: the game data's `floorAt` (outlines,
 * then ranges) when it answers one; else, inside a layer group's box more
 * than BELOW_OUTLINES under all of the group's outlines, the group's deepest
 * floor (several such groups: the smallest box); else 0, the surface.
 */
export function pinFloorAt(
  floors: PinFloors,
  scene: number,
  x: number,
  y: number,
  z: number,
): number {
  const on = floorAt(floors.index, scene, x, y, z)
  if (on) return on
  let best: DeepGroup | undefined
  for (const g of floors.deep) {
    if (g.scene !== scene || x < g.x0 || x > g.x1 || z < g.z0 || z > g.z1) continue
    if (y >= g.bottom - BELOW_OUTLINES) continue
    if (!best || g.area < best.area) best = g
  }
  return best?.floor ?? 0
}

/** A place's floor: `pinFloorAt` bound to its data. */
export type FloorOf = (scene: number, x: number, y: number, z: number) => number
