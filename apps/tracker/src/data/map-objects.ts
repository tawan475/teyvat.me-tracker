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
import type { ChestRecord } from '@gdt/shared/chests'
import {
  OBJECT_FAMILIES,
  clearObject,
  decodeObjectStore,
  objectNotDone,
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
 * desert hourglass takes none: no marker kind holds hourglasses (measured
 * on 342 real objects against the 25596393 markers: 0 of 11 hourglasses had
 * a marker of any kind within 12), so it is read and stored but never
 * unmarks anything. A rock pile is "Large/Small Rock Pile" or the "Stone
 * Pile (Mora chest)" a real pile sat on. A sand pile (`Desert_Sandpile`, a
 * buried chest) is "Buried Chest", "Buried Chest (Sand)" or the desert's
 * "Sand Pile".
 */
export const FAMILY_KINDS: Readonly<Record<ObjectFamily, readonly string[]>> = {
  [OBJECT_FAMILIES.seelieCourt]: ['puzzle.seelie', 'puzzle.electro-seelie'],
  [OBJECT_FAMILIES.elementalMonument]: ['puzzle.elemental-monument'],
  [OBJECT_FAMILIES.torchPuzzle]: ['puzzle.torch-puzzle'],
  [OBJECT_FAMILIES.desertHourglass]: [],
  [OBJECT_FAMILIES.timeTrial]: ['puzzle.time-trial-challenge'],
  [OBJECT_FAMILIES.rockPile]: [
    'puzzle.large-rock-pile',
    'puzzle.small-rock-pile',
    'other.stone-pile-mora-chest',
  ],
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
 * hourglass: 12 (it has no kinds, FAMILY_KINDS). The rest sit on their
 * marker, as chests do (CHEST_MATCH_DISTANCE): 16.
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

/** A chest Capture saw opened: where, and its opening's time (unix s). */
export interface OpenedChest {
  x: number
  z: number
  at: number
}

/**
 * The scene's chests Capture saw opened (status opened, not by hand), with
 * the opening's own time (else the observation's): objectOverrides' `opened`.
 */
export function capturedOpenings(
  records: readonly Pick<ChestRecord, 'x' | 'z' | 'status' | 'hand' | 'openedAt' | 'at'>[],
): OpenedChest[] {
  const out: OpenedChest[] = []
  for (const r of records) {
    if (r.status !== 'opened' || r.hand) continue
    out.push({ x: r.x, z: r.z, at: r.openedAt > 0 ? r.openedAt : r.at })
  }
  return out
}

/**
 * The marker of a family nearest a spot within OBJECT_MATCH_DISTANCE (the
 * surface one at an equal distance, then the lower number), or null: over
 * `groups`' markers of the family's kinds, bucketed once.
 */
function familyNearest(
  groups: readonly (MarkerGroup | undefined)[],
  kinds: readonly Pick<MarkerKind, 'id' | 'ref'>[],
): (family: ObjectFamily, px: number, pz: number) => number | null {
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
  /** The marker of `family` nearest (x, z) within its distance, or null. */
  return (family: ObjectFamily, px: number, pz: number): number | null => {
    const grid = grids.get(family)
    if (!grid) return null
    const reach = OBJECT_MATCH_DISTANCE[family]
    const cx = Math.floor(px / reach)
    const cz = Math.floor(pz / reach)
    let best: { n: number; d: number; floor: number } | null = null
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const [n, x, z, floor] of grid.get(`${cx + dx}:${cz + dz}`) ?? []) {
          const d = Math.hypot(x! - px, z! - pz)
          if (d > reach) continue
          const next = { n: n!, d, floor: floor! }
          if (!best || closer(next, best)) best = next
        }
      }
    }
    return best?.n ?? null
  }
}

/**
 * Marker number → the objects that keep it unmarked: every object of the
 * scene's store that Capture saw not done (and not dismissed by hand) takes
 * the NEAREST marker of its family's kinds within OBJECT_MATCH_DISTANCE, on
 * any floor (objects carry a height, markers a floor id: the two are not
 * comparable, so at an equal distance the surface marker wins, then the
 * lower number). One marker per object; several objects may keep one
 * marker (the torches of one puzzle). `groups` are the loaded marker files
 * of the scene's map.
 *
 * `opened`: the chests Capture saw OPENED on this scene (never a hand
 * opening), each with its opening's time (unix s). One that takes the same
 * marker as an object (the nearest of the family's kinds within its
 * distance, as the object does) with its opening at or after the object's
 * sighting ends that object's override: a rock or sand pile has no done
 * state of its own, the chest under it is the sign it is done.
 */
export function objectOverrides(
  records: readonly ObjectRecord[],
  groups: readonly (MarkerGroup | undefined)[],
  kinds: readonly Pick<MarkerKind, 'id' | 'ref'>[],
  opened: readonly OpenedChest[] = [],
): Map<number, ObjectKey[]> {
  const out = new Map<number, ObjectKey[]>()
  const live = records.filter(recordUnmarks)
  if (!live.length) return out
  const nearest = familyNearest(groups, kinds)
  // Per family: marker → the newest Capture opening of a chest that takes it.
  const openings = new Map<ObjectFamily, Map<number, number>>()
  if (opened.length) {
    for (const family of new Set(live.map((r) => r.family as ObjectFamily))) {
      const byMarker = new Map<number, number>()
      for (const chest of opened) {
        const n = nearest(family, chest.x, chest.z)
        if (n !== null) byMarker.set(n, Math.max(byMarker.get(n) ?? 0, chest.at))
      }
      if (byMarker.size) openings.set(family, byMarker)
    }
  }
  for (const record of live) {
    const family = record.family as ObjectFamily
    const n = nearest(family, record.x, record.z)
    if (n === null) continue
    const openedAt = openings.get(family)?.get(n)
    if (openedAt !== undefined && openedAt >= record.at) continue
    const list = out.get(n) ?? []
    list.push([record.group, record.config])
    out.set(n, list)
  }
  return out
}

/**
 * The markers an object the account's Capture saw DONE takes (the nearest
 * of its family's kinds within OBJECT_MATCH_DISTANCE, as objectOverrides):
 * a sighting (never a hand record) in a state that is not "not done", of a
 * family with a done state (a rock or sand pile has none). The chest card
 * says "Puzzle done" on them when a Capture chest is tied there too.
 */
export function markersDoneByObjects(
  records: readonly ObjectRecord[],
  groups: readonly (MarkerGroup | undefined)[],
  kinds: readonly Pick<MarkerKind, 'id' | 'ref'>[],
): Set<number> {
  const out = new Set<number>()
  const done = records.filter(
    (r) =>
      !r.hand &&
      r.family !== OBJECT_FAMILIES.rockPile &&
      r.family !== OBJECT_FAMILIES.sandPile &&
      r.family in FAMILY_KINDS &&
      !objectNotDone(r.family, r.state),
  )
  if (!done.length) return out
  const nearest = familyNearest(groups, kinds)
  for (const record of done) {
    const n = nearest(record.family as ObjectFamily, record.x, record.z)
    if (n !== null) out.add(n)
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
 * The objects "Mark found" on marker `n` dismisses: those keeping it
 * unmarked, whether its found state is a hand mark or a chest the store
 * matched to it (both branches of the card's button); none for "Mark not
 * found".
 */
export function objectsToDismiss(
  found: boolean,
  n: number,
  overrides: ReadonlyMap<number, readonly ObjectKey[]>,
): readonly ObjectKey[] {
  return found ? (overrides.get(n) ?? []) : []
}

/**
 * The scene's records after a hand dismissal of `keys` at `now` (unix s):
 * what the page shows at once while the PATCH is on its way (the server does
 * the same, `clearObject`).
 */
export function clearedLocally(
  records: readonly ObjectRecord[],
  keys: readonly ObjectKey[],
  now: number,
): ObjectRecord[] {
  const wanted = new Set(keys.map(([g, c]) => `${g}:${c}`))
  return records.map((r) => (wanted.has(`${r.group}:${r.config}`) ? (clearObject(r, now) ?? r) : r))
}
