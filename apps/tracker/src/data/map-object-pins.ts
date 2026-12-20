/**
 * Map pins made from world objects (1.21.20; the user's rule, 2026-12-12):
 * the seed markers lack some puzzles, so an object Capture saw becomes a pin
 * of its family's kind when NO seed marker of the family's kinds is near it
 * (OBJECT_MATCH_DISTANCE). For everyone once POOL_OBJECT_MIN_ACCOUNTS
 * accounts saw it (the public list, GET /api/map/objects/:scene); on the
 * account's own map at once from its own Capture (its object store). The
 * pins are the kind's pins exactly (the kind's id, its group), put into that
 * group's file, so counts, the region filter, Hide found, Track left and the
 * bulk mark treat them like the seed's. Pure (the tests' project has no DOM).
 */

import {
  OBJECT_FAMILIES,
  recordFound,
  recordUnmarks,
  type ObjectFamily,
  type ObjectRecord,
  type PoolObjectRow,
} from '@gdt/shared/map-objects'
import { FAMILY_KINDS, OBJECT_MATCH_DISTANCE, type ObjectKey } from './map-objects'
import { markerGroup, type MarkerGroup, type MarkerKind } from './map-markers'
import { fillAreas } from './map-marker-view'
import type { FloorOf } from './map-pin-floor'

/**
 * Object pins take marker numbers from here, OBJECT_PIN_SPAN of them: above
 * every marker file's numbers and below the own chests' (OWN_CHEST_BASE), so
 * their public id (10^9 + n) stays a positive int32 and the found marks
 * accept them. A pin's number comes from its object's scene and key, so a
 * link to it (Share) opens the same pin later.
 */
export const OBJECT_PIN_BASE = 1_050_000_000
export const OBJECT_PIN_SPAN = 2 ** 24

/** Whether marker number `n` is an object pin's. */
export const isObjectPin = (n: number | null): n is number =>
  n !== null && n >= OBJECT_PIN_BASE && n < OBJECT_PIN_BASE + OBJECT_PIN_SPAN

/** An object's pin number: FNV-1a of `scene:group:config`, within the span. */
export function objectPinNumber(scene: number, group: number, config: number): number {
  const text = `${scene}:${group}:${config}`
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return OBJECT_PIN_BASE + (hash % OBJECT_PIN_SPAN)
}

/**
 * Objects of one family nearer than this (game units, x/z) are one pin: the
 * same puzzle reported under two keys, or the public list's copy of an
 * object the account's own Capture saw.
 */
export const OBJECT_PIN_MERGE = 4

/** The kind an object pin of each family is: the first of FAMILY_KINDS the seed has. */
export function pinKinds(kinds: readonly MarkerKind[]): Map<ObjectFamily, MarkerKind> {
  const out = new Map<ObjectFamily, MarkerKind>()
  for (const [family, refs] of Object.entries(FAMILY_KINDS)) {
    for (const ref of refs) {
      const kind = kinds.find((k) => k.ref === ref)
      if (kind) {
        out.set(Number(family) as ObjectFamily, kind)
        break
      }
    }
  }
  return out
}

/** The marker groups that hold any kind of a family (all must be loaded before its pins are made). */
export function familyGroups(
  family: ObjectFamily,
  kinds: readonly Pick<MarkerKind, 'group' | 'ref'>[],
): Set<string> {
  const refs = FAMILY_KINDS[family] ?? []
  return new Set(kinds.filter((k) => refs.includes(k.ref)).map((k) => k.group))
}

/** One map pin made from objects. */
export interface ObjectPin {
  n: number
  /** The pin's kind id and its marker group. */
  kind: number
  group: string
  family: ObjectFamily
  x: number
  z: number
  /**
   * Its floor, as the seed markers' `floor` column (a MapLayerFloor id, 0 the
   * surface): its lowest key's object's, by `floorOf` (0 without it).
   */
  floor: number
  /** Every object the pin stands for (one, or several of one place), ascending. */
  keys: ObjectKey[]
  /** The public list's copy of each key it has: what a hand mark makes a record from. */
  pool: Map<string, { family: number; x: number; y: number; z: number }>
}

const keyOf = (group: number, config: number) => `${group}:${config}`

/**
 * The scene's object pins: the public list's objects and the account's own
 * records (any state, never one made by hand), of a family with a pin kind
 * whose group the map's rail has, once every rail group holding one of the
 * family's kinds is loaded (`seeds`: the seed files, never with pins in
 * them), that no seed marker of the family's kinds is within
 * OBJECT_MATCH_DISTANCE of. The desert hourglass has no kind: none. Objects
 * of one family and one group id (the key's part before `:`) are one puzzle:
 * one pin at their centre, and none when any of them is near a seed marker
 * (T29a: a monument's six tablets were six pins). Puzzles of one family
 * within OBJECT_PIN_MERGE of each other are one pin too. A pin is numbered
 * from its lowest key (objectPinNumber; the next free number on the rare
 * clash), so a one-object pin keeps the number it always had. Its floor is
 * the lowest key's object's place by `floorOf` (data/map-pin-floor.ts; the
 * surface without it). Ascending.
 */
export function objectPins(input: {
  scene: number
  pool: readonly PoolObjectRow[]
  own: readonly ObjectRecord[]
  seeds: ReadonlyMap<string, MarkerGroup>
  kinds: readonly MarkerKind[]
  rail: ReadonlySet<string>
  floorOf?: FloorOf
}): ObjectPin[] {
  const { scene, seeds, kinds, rail } = input
  const pinKind = pinKinds(kinds)
  // Families whose pins can be made now.
  const ready = new Map<ObjectFamily, MarkerKind>()
  for (const [family, kind] of pinKind) {
    if (family === OBJECT_FAMILIES.desertHourglass || !rail.has(kind.group)) continue
    const groups = [...familyGroups(family, kinds)].filter((g) => rail.has(g))
    if (groups.every((g) => seeds.has(g))) ready.set(family, kind)
  }
  if (!ready.size) return []
  // The candidates, by key: the account's own sightings over the list's copies.
  const candidates = new Map<
    string,
    { group: number; config: number; family: ObjectFamily; x: number; y: number; z: number }
  >()
  const pooled = new Map<string, { family: number; x: number; y: number; z: number }>()
  for (const [key, family, x, y, z] of input.pool) {
    const [group, config] = key.split(':').map(Number) as [number, number]
    if (!group || !config || !ready.has(family as ObjectFamily)) continue
    pooled.set(key, { family, x, y, z })
    candidates.set(key, { group, config, family: family as ObjectFamily, x, y, z })
  }
  for (const r of input.own) {
    if (r.hand || !ready.has(r.family as ObjectFamily)) continue
    candidates.set(keyOf(r.group, r.config), {
      group: r.group,
      config: r.config,
      family: r.family as ObjectFamily,
      x: r.x,
      y: r.y,
      z: r.z,
    })
  }
  if (!candidates.size) return []
  // The seed markers of each family's kinds, by cells of its distance.
  const kindFamily = new Map<number, ObjectFamily[]>()
  for (const family of ready.keys()) {
    for (const kind of kinds) {
      if (!FAMILY_KINDS[family].includes(kind.ref)) continue
      kindFamily.set(kind.id, [...(kindFamily.get(kind.id) ?? []), family])
    }
  }
  const grids = new Map<ObjectFamily, Map<string, [number, number][]>>()
  for (const file of seeds.values()) {
    for (let i = 0; i < file.length; i++) {
      for (const family of kindFamily.get(file.kind[i]!) ?? []) {
        const cell = OBJECT_MATCH_DISTANCE[family]
        let grid = grids.get(family)
        if (!grid) grids.set(family, (grid = new Map()))
        const k = `${Math.floor(file.x[i]! / cell)}:${Math.floor(file.z[i]! / cell)}`
        let list = grid.get(k)
        if (!list) grid.set(k, (list = []))
        list.push([file.x[i]!, file.z[i]!])
      }
    }
  }
  const nearSeed = (family: ObjectFamily, x: number, z: number): boolean => {
    const grid = grids.get(family)
    if (!grid) return false
    const reach = OBJECT_MATCH_DISTANCE[family]
    const cx = Math.floor(x / reach)
    const cz = Math.floor(z / reach)
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const [mx, mz] of grid.get(`${cx + dx}:${cz + dz}`) ?? []) {
          if (Math.hypot(mx - x, mz - z) <= reach) return true
        }
      }
    }
    return false
  }
  // One puzzle per family and group id (T29a): its objects (a monument's tablets, a time
  // trial's parts) are one pin, and none at all when any of them is on a seed marker.
  type Candidate = {
    group: number
    config: number
    family: ObjectFamily
    x: number
    y: number
    z: number
  }
  const clusters = new Map<string, Candidate[]>()
  const sorted = [...candidates.values()].sort((a, b) => a.group - b.group || a.config - b.config)
  for (const c of sorted) {
    const id = `${c.family}:${c.group}`
    const list = clusters.get(id)
    if (list) list.push(c)
    else clusters.set(id, [c])
  }
  const pins: ObjectPin[] = []
  const used = new Set<number>()
  // In the order of each cluster's lowest key (the members are ascending), as single objects were.
  const ordered = [...clusters.values()].sort(
    (a, b) => a[0]!.group - b[0]!.group || a[0]!.config - b[0]!.config,
  )
  for (const members of ordered) {
    const first = members[0]!
    if (members.some((c) => nearSeed(c.family, c.x, c.z))) continue
    const x = centre(members.map((c) => c.x))
    const z = centre(members.map((c) => c.z))
    const keys: ObjectKey[] = members.map((c) => [c.group, c.config])
    const copies = members.flatMap((c) => {
      const key = keyOf(c.group, c.config)
      const copy = pooled.get(key)
      return copy ? [[key, copy] as const] : []
    })
    // Another group's pin of the family within a few units: the same puzzle under two keys.
    const near = pins.find(
      (p) => p.family === first.family && Math.hypot(p.x - x, p.z - z) <= OBJECT_PIN_MERGE,
    )
    if (near) {
      near.keys.push(...keys)
      for (const [key, copy] of copies) near.pool.set(key, copy)
      continue
    }
    let n = objectPinNumber(scene, first.group, first.config)
    while (used.has(n)) n = n + 1 >= OBJECT_PIN_BASE + OBJECT_PIN_SPAN ? OBJECT_PIN_BASE : n + 1
    used.add(n)
    const kind = ready.get(first.family)!
    pins.push({
      n,
      kind: kind.id,
      group: kind.group,
      family: first.family,
      x,
      z,
      floor: input.floorOf?.(scene, first.x, first.y, first.z) ?? 0,
      keys,
      pool: new Map(copies),
    })
  }
  return pins.sort((a, b) => a.n - b.n)
}

/** The centre of a puzzle's objects, to the hundredth like the stored positions (one object: its own). */
function centre(values: readonly number[]): number {
  const sum = values.reduce((s, v) => s + v, 0)
  return Math.round((sum / values.length) * 100) / 100
}

/**
 * The seed files with the pins put in (each into its kind's group, after
 * the seed's points: their numbers are above every seed number, so the file
 * stays sorted). Each pin keeps its floor (ObjectPin.floor: the badge, the
 * floor picker and opening it read it like a seed marker's); its area is the
 * nearest seed point's (fillAreas). A file without pins is
 * the seed's own object.
 */
export function withObjectPins(
  seeds: ReadonlyMap<string, MarkerGroup>,
  pins: readonly ObjectPin[],
): Map<string, MarkerGroup> {
  const out = new Map(seeds)
  if (!pins.length) return out
  const byGroup = new Map<string, ObjectPin[]>()
  for (const pin of pins) {
    if (!seeds.has(pin.group)) continue
    byGroup.set(pin.group, [...(byGroup.get(pin.group) ?? []), pin])
  }
  for (const [id, list] of byGroup) {
    const own = markerGroup(list.length)
    list.forEach((pin, i) => {
      own.n[i] = pin.n
      own.kind[i] = pin.kind
      own.x[i] = pin.x
      own.z[i] = pin.z
      own.floor[i] = pin.floor
    })
    fillAreas([own], [...seeds.values()])
    const seed = seeds.get(id)!
    const length = seed.length + own.length
    const joined = markerGroup(length)
    for (const column of ['n', 'kind', 'x', 'z', 'floor', 'area'] as const) {
      const into: { set(values: ArrayLike<number>, offset: number): void } = joined[column]
      into.set(seed[column], 0)
      into.set(own[column], seed.length)
    }
    out.set(id, joined)
  }
  return out
}

/** Records by key, from the account's scene store. */
export const recordsByKey = (records: readonly ObjectRecord[]): Map<string, ObjectRecord> =>
  new Map(records.map((r) => [keyOf(r.group, r.config), r]))

/** What a pin is in the account's eyes. */
export interface PinState {
  found: boolean
  /** Found because Capture saw it done (never undone by hand). */
  byCapture: boolean
  /** Found by a hand mark (a hand record, a dismissal, or the browser's marks): can be undone. */
  byHand: boolean
  /** Not found because the account's own Capture saw it not done (a bulk "found" leaves it). */
  seenNotDone: boolean
  /**
   * Nothing of the account's own says anything about it (no sighting of any
   * of its objects, no hand mark): the map cannot know (T29a). Shown not
   * found, but never tracked or picked by a bulk mark, and Hide found leaves
   * it out; the card says "Not seen by your Capture yet".
   */
  unknown: boolean
}

/**
 * A pin's state: an own sighting not done (and not dismissed) of any of its
 * objects keeps it not found; else a record found (recordFound: done by
 * Capture, or by hand) makes it found; else `local` (the browser's marks,
 * signed out or as a guest) decides; else not found, and unknown when no
 * object of it has a record.
 */
export function pinState(
  pin: Pick<ObjectPin, 'n' | 'keys'>,
  own: ReadonlyMap<string, ObjectRecord>,
  local: ReadonlySet<number>,
): PinState {
  const records = pin.keys.flatMap(([g, c]) => own.get(keyOf(g, c)) ?? [])
  if (records.some((r) => !r.hand && recordUnmarks(r))) {
    return { found: false, byCapture: false, byHand: false, seenNotDone: true, unknown: false }
  }
  const byCapture = records.some((r) => !r.hand && !r.dismissed && recordFound(r))
  const byHand = records.some((r) => r.dismissed) || local.has(pin.n)
  const found = byCapture || byHand
  return {
    found,
    byCapture,
    byHand,
    seenNotDone: false,
    unknown: !found && records.length === 0,
  }
}

/** The pins whose state is unknown to the account (PinState.unknown), by number. */
export function unknownPins(states: ReadonlyMap<number, PinState>): Set<number> {
  const out = new Set<number>()
  for (const [n, state] of states) if (state.unknown) out.add(n)
  return out
}

/** `set` with `more` in (`set` itself when `more` adds nothing). */
export function withMore(set: ReadonlySet<number>, more: ReadonlySet<number>): ReadonlySet<number> {
  let out: Set<number> | null = null
  for (const n of more) {
    if (set.has(n)) continue
    out ??= new Set(set)
    out.add(n)
  }
  return out ?? set
}

/** The pins' states, by pin number. */
export function pinStates(
  pins: readonly ObjectPin[],
  own: readonly ObjectRecord[],
  local: ReadonlySet<number>,
): Map<number, PinState> {
  const byKey = recordsByKey(own)
  return new Map(pins.map((pin) => [pin.n, pinState(pin, byKey, local)]))
}

/**
 * The objects a hand change of a pin sends (PATCH …/map-objects): found =
 * every key (held records are dismissed, the others made by hand from the
 * public list's copy); not found = the keys whose record a hand made or
 * dismissed.
 */
export function pinChangeKeys(
  pin: Pick<ObjectPin, 'keys'>,
  found: boolean,
  own: ReadonlyMap<string, ObjectRecord>,
): ObjectKey[] {
  if (found) return pin.keys.map(([g, c]) => [g, c])
  return pin.keys.filter(([g, c]) => {
    const r = own.get(keyOf(g, c))
    return !!r && (r.hand || r.dismissed)
  })
}
