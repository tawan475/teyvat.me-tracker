/**
 * The world objects Teyvat.me Capture saw (`gi_objects`, merged into one
 * store per account and scene: `@gdt/shared/map-objects`), the browser's
 * side: each object Capture saw NOT done is matched to a seed marker of its
 * kind by position and takes a wrong Found mark off it (the user's rulings,
 * 2026-12-10: "Unmark only, all kinds"; Seelies by "Nearest Seelie
 * marker"). Nothing here ever marks a marker found. Pure (the tests' project
 * has no DOM): components/map/use-map-objects.ts and MapPage run it.
 */

import { fromBase64 } from '@gdt/shared/base64'
import {
  OBJECT_FAMILIES,
  decodeObjectStore,
  recordUnmarks,
  type ObjectFamily,
  type ObjectRecord,
} from '@gdt/shared/map-objects'
import type { MarkerGroup, MarkerKind } from './map-markers'

// ---- the store ----------------------------------------------------------------------------

/**
 * The account's object store as answered, every scene decoded; `readable`
 * is false when a scene could not be (another format, damaged): that scene
 * is left out, never read as "no objects".
 */
export function readObjectScenes(scenes: Record<string, { data: string }>): {
  scenes: Map<number, readonly ObjectRecord[]>
  readable: boolean
} {
  const out = new Map<number, readonly ObjectRecord[]>()
  let readable = true
  for (const [scene, row] of Object.entries(scenes)) {
    const bytes = fromBase64(row.data)
    const records = bytes ? decodeObjectStore(bytes) : null
    if (!records) readable = false
    else if (records.length) out.set(Number(scene), records)
  }
  return { scenes: out, readable }
}

// ---- which markers an object can be -------------------------------------------------------

/**
 * The marker kinds (kinds.json `ref`) each family's objects unmark. The
 * desert hourglass has no kind of its own in the seed: its puzzles are
 * among "Other Puzzles" (most of the desert's puzzle markers) and "Sumeru
 * Puzzles", so it takes those, within a tight distance. A sand pile
 * (`Desert_Sandpile`, a buried chest) is "Buried Chest", "Buried Chest
 * (Sand)" or the desert's "Sand Pile".
 */
export const FAMILY_KINDS: Readonly<Record<ObjectFamily, readonly string[]>> = {
  [OBJECT_FAMILIES.seelieCourt]: ['puzzle.seelie', 'puzzle.electro-seelie'],
  [OBJECT_FAMILIES.elementalMonument]: ['puzzle.elemental-monument'],
  [OBJECT_FAMILIES.torchPuzzle]: ['puzzle.torch-puzzle'],
  [OBJECT_FAMILIES.desertHourglass]: ['puzzle.other', 'puzzle.sumeru-puzzles'],
  [OBJECT_FAMILIES.timeTrial]: ['puzzle.time-trial-challenge'],
  [OBJECT_FAMILIES.rockPile]: ['puzzle.large-rock-pile', 'puzzle.small-rock-pile'],
  [OBJECT_FAMILIES.sandPile]: [
    'puzzle.buried-chest',
    'puzzle.buried-chest-sand',
    'other.sand-pile',
  ],
}

/**
 * How far (game units, x/z) an object may be from the marker it unmarks.
 * A Seelie court is where the Seelie ENDS, its marker where it waits: the
 * nearest Seelie marker within 120 (the seed's Seelie markers at 7.2 are a
 * median 99 apart from their nearest neighbour, so 120 reaches the court's
 * own Seelie on most routes while the nearest-wins rule keeps a far one
 * from taking it). Monument
 * tablets and torches stand around their puzzle's one marker: 20. The
 * hourglass shares broad kinds: 12. The rest sit on their marker, as chests
 * do (CHEST_MATCH_DISTANCE): 16.
 */
export const OBJECT_MATCH_DISTANCE: Readonly<Record<ObjectFamily, number>> = {
  [OBJECT_FAMILIES.seelieCourt]: 120,
  [OBJECT_FAMILIES.elementalMonument]: 20,
  [OBJECT_FAMILIES.torchPuzzle]: 20,
  [OBJECT_FAMILIES.desertHourglass]: 12,
  [OBJECT_FAMILIES.timeTrial]: 16,
  [OBJECT_FAMILIES.rockPile]: 16,
  [OBJECT_FAMILIES.sandPile]: 16,
}

/** The marker groups that hold the families' kinds (the files the match needs loaded). */
export function objectGroups(
  records: readonly ObjectRecord[],
  kinds: readonly Pick<MarkerKind, 'group' | 'ref'>[],
): Set<string> {
  const families = new Set(records.filter(recordUnmarks).map((r) => r.family))
  const out = new Set<string>()
  for (const family of families) {
    const refs = FAMILY_KINDS[family as ObjectFamily]
    if (!refs) continue
    for (const kind of kinds) if (refs.includes(kind.ref)) out.add(kind.group)
  }
  return out
}

/** Kind id → the families whose objects it can be. */
export function kindFamilies(
  kinds: readonly Pick<MarkerKind, 'id' | 'ref'>[],
): Map<number, ObjectFamily[]> {
  const out = new Map<number, ObjectFamily[]>()
  for (const [family, refs] of Object.entries(FAMILY_KINDS)) {
    for (const kind of kinds) {
      if (!refs.includes(kind.ref)) continue
      const list = out.get(kind.id) ?? []
      list.push(Number(family) as ObjectFamily)
      out.set(kind.id, list)
    }
  }
  return out
}

/** A candidate marker nearer than `best`: by distance, then the surface one, then the lower number. */
function closer(
  a: { n: number; d: number; floor: number },
  b: { n: number; d: number; floor: number },
): boolean {
  if (a.d !== b.d) return a.d < b.d
  const surface = Number(a.floor !== 0) - Number(b.floor !== 0)
  if (surface !== 0) return surface < 0
  return a.n < b.n
}

/** An object's identity within its scene (the PATCH's pair). */
export type ObjectKey = [group: number, config: number]

/**
 * Marker number → the objects that keep it unmarked: every object of the
 * scene's store that Capture saw not done (and no hand clear since) takes
 * the NEAREST marker of its family's kinds within OBJECT_MATCH_DISTANCE, on
 * any floor (objects carry a height, markers a floor id: the two are not
 * comparable, so at an equal distance the surface marker wins, then the
 * lower number). One marker per object; several objects may keep one
 * marker (the torches of one puzzle). `groups` are the loaded marker files
 * of the scene's map.
 */
export function objectOverrides(
  records: readonly ObjectRecord[],
  groups: readonly (MarkerGroup | undefined)[],
  kinds: readonly Pick<MarkerKind, 'id' | 'ref'>[],
): Map<number, ObjectKey[]> {
  const out = new Map<number, ObjectKey[]>()
  const live = records.filter(recordUnmarks)
  if (!live.length) return out
  const families = kindFamilies(kinds)
  // Per family: its markers bucketed by cells of its own distance.
  const grids = new Map<number, Map<string, number[][]>>()
  for (const group of groups) {
    if (!group) continue
    for (let i = 0; i < group.length; i++) {
      for (const family of families.get(group.kind[i]!) ?? []) {
        const cell = OBJECT_MATCH_DISTANCE[family]
        let grid = grids.get(family)
        if (!grid) grids.set(family, (grid = new Map()))
        const key = `${Math.floor(group.x[i]! / cell)}:${Math.floor(group.z[i]! / cell)}`
        let list = grid.get(key)
        if (!list) grid.set(key, (list = []))
        list.push([group.n[i]!, group.x[i]!, group.z[i]!, group.floor[i]!])
      }
    }
  }
  for (const record of live) {
    const family = record.family as ObjectFamily
    const grid = grids.get(family)
    if (!grid) continue
    const reach = OBJECT_MATCH_DISTANCE[family]
    const cx = Math.floor(record.x / reach)
    const cz = Math.floor(record.z / reach)
    let best: { n: number; d: number; floor: number } | null = null
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const [n, x, z, floor] of grid.get(`${cx + dx}:${cz + dz}`) ?? []) {
          const d = Math.hypot(x! - record.x, z! - record.z)
          if (d > reach) continue
          const next = { n: n!, d, floor: floor! }
          if (!best || closer(next, best)) best = next
        }
      }
    }
    if (!best) continue
    const list = out.get(best.n) ?? []
    list.push([record.group, record.config])
    out.set(best.n, list)
  }
  return out
}

// ---- what the map shows -------------------------------------------------------------------

/**
 * Found as the map shows it with the objects: `found` without the markers
 * objects keep unmarked (whatever their hand mark: Capture saw them not done
 * after it, like a chest seen closed). `found` itself when none is.
 */
export function withoutUnmarked(
  found: ReadonlySet<number>,
  overrides: ReadonlyMap<number, readonly ObjectKey[]>,
): ReadonlySet<number> {
  let out: Set<number> | null = null
  for (const n of overrides.keys()) {
    if (!found.has(n)) continue
    out ??= new Set(found)
    out.delete(n)
  }
  return out ?? found
}

/**
 * The scene's records after a hand clear of `keys` at `now` (unix s): what
 * the page shows at once while the PATCH is on its way (the server does the
 * same, `clearObject`).
 */
export function clearedLocally(
  records: readonly ObjectRecord[],
  keys: readonly ObjectKey[],
  now: number,
): ObjectRecord[] {
  const wanted = new Set(keys.map(([g, c]) => `${g}:${c}`))
  return records.map((r) =>
    wanted.has(`${r.group}:${r.config}`) && !r.hand
      ? { ...r, hand: true, at: Math.max(now, r.at + 1) }
      : r,
  )
}
