/**
 * The chests Teyvat.me Capture saw on the map (`gi_chests`, merged into one
 * store per account and scene: `@gdt/shared/chests`), the browser's side:
 * each stored chest matched to a seed marker by position, what the map shows
 * per marker (the store decides where it has the chest, the hand marks
 * elsewhere: swarm-log D27), the chests no marker took ("own chests", drawn
 * as pins of their own), the card's facts and the bulk mark's selection.
 * Pure (the tests' project has no DOM): components/map/use-map-chests.ts and
 * MapPage run it.
 */

import { decodeChestStore, type ChestRecord } from '@gdt/shared/chests'
import { fromBase64 } from '@gdt/shared/base64'
import { markerGroup, type MarkerGroup, type MarkerKind, type MarkerKinds } from './map-markers'

// ---- the store ----------------------------------------------------------------------------

/** One scene's blob as answered (base64), decoded; null when unreadable (another format, damaged). */
export function decodeChestScene(data: string): ChestRecord[] | null {
  const bytes = fromBase64(data)
  return bytes ? decodeChestStore(bytes) : null
}

// ---- matching -----------------------------------------------------------------------------

/** A chest and a marker are one when they are at most this far apart (game units, x/z). */
export const CHEST_MATCH_DISTANCE = 12

/**
 * The marker groups a stored chest can be: the chests, and the puzzles
 * (HoYoLAB's "Puzzle Chest" group: every point of it marks a chest reached
 * by a puzzle, which is why its kinds draw the chest icon).
 */
export const CHEST_GROUPS: readonly string[] = ['chests', 'puzzles']

/** The grid's cell: twice the match distance, so the 3×3 cells around a spot hold all within it twice over. */
const CELL = CHEST_MATCH_DISTANCE * 2

const cellKey = (cx: number, cz: number) => (cx + 0x8000) * 0x10000 + (cz + 0x8000)

/** Positions bucketed by cell. */
function grid(x: ArrayLike<number>, z: ArrayLike<number>, keep: (i: number) => boolean) {
  const cells = new Map<number, number[]>()
  for (let i = 0; i < x.length; i++) {
    if (!keep(i)) continue
    const key = cellKey(Math.floor(x[i]! / CELL), Math.floor(z[i]! / CELL))
    let list = cells.get(key)
    if (!list) cells.set(key, (list = []))
    list.push(i)
  }
  return cells
}

/** Calls `visit` for every index in the 3×3 cells around (x, z). */
function around(
  cells: Map<number, number[]>,
  x: number,
  z: number,
  visit: (i: number) => void,
): void {
  const cx = Math.floor(x / CELL)
  const cz = Math.floor(z / CELL)
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const list = cells.get(cellKey(cx + dx, cz + dz))
      if (list) for (const i of list) visit(i)
    }
  }
}

/** The candidate markers of a map as flat columns. */
export interface ChestCandidates {
  n: number[]
  x: number[]
  z: number[]
}

/**
 * The markers a chest may be: those of `groups` (the map's loaded chests and
 * puzzles files) that `onFloor` keeps (on a picked floor: that floor's and
 * those whose floor is unknown).
 */
export function chestCandidates(
  groups: readonly (MarkerGroup | undefined)[],
  onFloor: (floor: number) => boolean,
): ChestCandidates {
  const out: ChestCandidates = { n: [], x: [], z: [] }
  for (const group of groups) {
    if (!group) continue
    for (let i = 0; i < group.length; i++) {
      if (!onFloor(group.floor[i]!)) continue
      out.n.push(group.n[i]!)
      out.x.push(group.x[i]!)
      out.z.push(group.z[i]!)
    }
  }
  return out
}

/** Which stored chests are which markers. */
export interface ChestMatch {
  /** Marker number → the index of its chest in the scene's records. */
  byMarker: Map<number, number>
  /** Indices of the records no marker took, in the store's order: the own chests. */
  own: number[]
}

/**
 * Matches a scene's stored chests to markers by position only (never by
 * tier: Capture's `tier` is the gadget's model level). Chest c and marker m
 * are one when m is c's nearest marker, c is m's nearest chest (ties: the
 * first), they are at most CHEST_MATCH_DISTANCE apart in x/z, and c's
 * second-nearest marker is at least twice as far as m (and not on the same
 * spot): a chest between two markers stays unmatched rather than taking the
 * wrong one. One pass over grids: no per-frame work.
 */
export function matchChests(
  records: readonly Pick<ChestRecord, 'x' | 'z'>[],
  markers: ChestCandidates,
): ChestMatch {
  const byMarker = new Map<number, number>()
  const own: number[] = []
  if (!records.length) return { byMarker, own }
  const markerCells = grid(markers.x, markers.z, () => true)
  const cx = records.map((r) => r.x)
  const cz = records.map((r) => r.z)
  const chestCells = grid(cx, cz, () => true)
  const limit = CHEST_MATCH_DISTANCE * CHEST_MATCH_DISTANCE
  for (let c = 0; c < records.length; c++) {
    const x = cx[c]!
    const z = cz[c]!
    // The nearest marker and the second-nearest distance (squared).
    let best = -1
    let d1 = Infinity
    let d2 = Infinity
    around(markerCells, x, z, (m) => {
      const dx = markers.x[m]! - x
      const dz = markers.z[m]! - z
      const d = dx * dx + dz * dz
      if (d < d1) {
        d2 = d1
        d1 = d
        best = m
      } else if (d < d2) {
        d2 = d
      }
    })
    // Twice as far = four times the squared distance.
    const taken = best >= 0 && d1 <= limit && d2 >= 4 * d1 && d2 > 0
    if (taken) {
      // The marker's own nearest chest must be this one.
      const mx = markers.x[best]!
      const mz = markers.z[best]!
      let near = -1
      let dn = Infinity
      around(chestCells, mx, mz, (i) => {
        const dx = cx[i]! - mx
        const dz = cz[i]! - mz
        const d = dx * dx + dz * dz
        if (d < dn || (d === dn && i < near)) {
          dn = d
          near = i
        }
      })
      if (near === c) {
        byMarker.set(markers.n[best]!, c)
        continue
      }
    }
    own.push(c)
  }
  return { byMarker, own }
}

// ---- own chests ---------------------------------------------------------------------------

/**
 * Own chests take marker numbers from here up (never a marker file's: those
 * stay far below; the public id 10^9 + n stays a positive int32). They have
 * no public id: never in a link, never commented on.
 */
export const OWN_CHEST_BASE = 1_100_000_000

/** Whether marker number `n` is an own chest's. */
export const isOwnChest = (n: number | null): n is number =>
  n !== null && n >= OWN_CHEST_BASE && n <= MAX_OWN

const MAX_OWN = 1_147_483_647

/** The own chests' kinds: ids from here (kinds.json's ids stay far below), one per stored tier 1..5. */
export const OWN_KIND_BASE = 0xff00

/** The seed tiered kind an own chest of Capture tier `tier` looks like: 5 (`_Lv5`) takes the Luxurious look. */
const lookTier = (tier: number) => Math.min(Math.max(tier, 1), 4)

/**
 * One drawable kind per stored tier (1..5), each a copy of the seed chest
 * kind of that look (its icon, host and fit; group `chests`, a `chest.` ref
 * so an opened one draws the open chest), and which seed kind it copies (its
 * name). Empty when the seed has no tiered chest kinds.
 */
export function ownChestKinds(kinds: Pick<MarkerKinds, 'kinds'>): {
  kinds: MarkerKind[]
  seedOf: Map<number, MarkerKind>
} {
  const out: MarkerKind[] = []
  const seedOf = new Map<number, MarkerKind>()
  for (let tier = 1; tier <= 5; tier++) {
    const seed = kinds.kinds.find((k) => k.group === 'chests' && k.tier === lookTier(tier))
    if (!seed) continue
    const id = OWN_KIND_BASE + tier
    out.push({ ...seed, id, ref: `chest.own-${tier}`, tier: lookTier(tier), n: 0 })
    seedOf.set(id, seed)
  }
  return { kinds: out, seedOf }
}

/**
 * The own chests as a marker group the canvas draws like the others:
 * numbers OWN_CHEST_BASE + i (i into `own`), the kind of their tier, their
 * exact position, the surface, no area (so a region filter keeps them).
 * Records of a tier with no kind are left out.
 */
export function ownChestGroup(
  records: readonly ChestRecord[],
  own: readonly number[],
  kinds: readonly MarkerKind[],
): MarkerGroup {
  const has = new Set(kinds.map((k) => k.id))
  const keep = own.filter((c) => has.has(OWN_KIND_BASE + records[c]!.tier))
  const group = markerGroup(keep.length)
  // Numbers by position in `own`, so they ascend (findMarker searches by halves).
  let at = 0
  for (let i = 0; i < own.length; i++) {
    const r = records[own[i]!]!
    if (!has.has(OWN_KIND_BASE + r.tier)) continue
    group.n[at] = OWN_CHEST_BASE + i
    group.kind[at] = OWN_KIND_BASE + r.tier
    group.x[at] = r.x
    group.z[at] = r.z
    at++
  }
  return group
}

// ---- what the map shows -------------------------------------------------------------------

/**
 * Found markers as the map shows them: the hand marks, except that a marker
 * matched to a stored chest takes the store's state (opened = found, seen =
 * not found, whatever its hand mark: Capture saw it closed after), plus the
 * opened own chests. `marks` itself when the store changes nothing.
 */
export function shownFound(
  marks: ReadonlySet<number>,
  records: readonly ChestRecord[],
  match: ChestMatch,
): ReadonlySet<number> {
  if (!match.byMarker.size && !match.own.some((c) => records[c]!.status === 'opened')) {
    return marks
  }
  const out = new Set(marks)
  for (const [n, c] of match.byMarker) {
    if (records[c]!.status === 'opened') out.add(n)
    else out.delete(n)
  }
  match.own.forEach((c, i) => {
    if (records[c]!.status === 'opened') out.add(OWN_CHEST_BASE + i)
  })
  return out
}

/** Markers matched to a chest Capture last saw closed: a bulk mark leaves them alone. */
export function closedByCapture(
  records: readonly ChestRecord[],
  match: ChestMatch,
): ReadonlySet<number> {
  const out = new Set<number>()
  for (const [n, c] of match.byMarker) if (records[c]!.status === 'seen') out.add(n)
  return out
}

// ---- the card -----------------------------------------------------------------------------

/** What a stored chest's card says. */
export interface ChestFacts {
  opened: boolean
  /**
   * When the capture that last saw it closed was taken (ms): "Your Capture saw
   * it"; null when no capture ever did (only reported opened, or opened by hand).
   */
  seenAt: number | null
  /** The opening's own time (ms) while opened, else null. */
  openedAt: number | null
  /** Item / count pairs of the opening; empty = unknown (never "it was empty"). */
  drops: readonly number[]
}

export function chestFacts(record: ChestRecord): ChestFacts {
  const opened = record.status === 'opened'
  return {
    opened,
    seenAt: record.seenAt > 0 ? record.seenAt * 1000 : null,
    openedAt: opened && record.openedAt > 0 ? record.openedAt * 1000 : null,
    drops: opened ? record.drops : [],
  }
}

/** Mora and Primogems lead "You got" (the game's own order of the chest's credits). */
export const MORA_ID = 202
export const PRIMOGEM_ID = 201

/** One item of "You got": its id, count and, when game data knows the id, its key and rarity. */
export interface DropRow {
  id: number
  count: number
  known: boolean
  rarity: number
}

/**
 * The drops in the card's order: Mora, then Primogems, then by rarity
 * (highest first), then by item id; an id game data does not know (`rarity`
 * answers undefined) is kept, last, as a plain count.
 */
export function orderDrops(
  pairs: readonly number[],
  rarity: (id: number) => number | undefined,
): DropRow[] {
  const rows: DropRow[] = []
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const id = pairs[i]!
    const r = rarity(id)
    rows.push({ id, count: pairs[i + 1]!, known: r !== undefined, rarity: r ?? 0 })
  }
  const lead = (id: number) => (id === MORA_ID ? 0 : id === PRIMOGEM_ID ? 1 : 2)
  return rows.sort(
    (a, b) =>
      lead(a.id) - lead(b.id) ||
      Number(b.known) - Number(a.known) ||
      b.rarity - a.rarity ||
      a.id - b.id,
  )
}

/** What game data says an item id is: a material's or a weapon's GOOD key. */
export interface DropItem {
  key: string
  weapon: boolean
}

/**
 * Item id → GOOD key, from the material index (its entries' ids) and the
 * weapons' catalog ids. A chest can also give artifacts: game data has no
 * piece ids, so those stay unknown (a plain count).
 */
export function dropItems(
  materials: Iterable<[key: string, id: number]>,
  weapons: Iterable<[key: string, id: number]>,
): Map<number, DropItem> {
  const out = new Map<number, DropItem>()
  for (const [key, id] of materials) if (!out.has(id)) out.set(id, { key, weapon: false })
  for (const [key, id] of weapons) if (!out.has(id)) out.set(id, { key, weapon: true })
  return out
}

// ---- bulk mark ----------------------------------------------------------------------------

/** What "Mark all shown…" would mark, and how many it leaves to Capture. */
export interface BulkPick {
  /** Marker numbers to mark found, ascending. */
  ns: number[]
  /** Markers left out because Capture last saw their chest closed. */
  skipped: number
}

/**
 * The bulk mark's markers (design M-A): one group's markers of the kinds
 * switched on, inside the region filter (null = the whole map; as the
 * canvas, markers with no area stay), not found as the map shows them; a
 * marker whose matched chest Capture last saw closed is counted in
 * `skipped`, never marked.
 */
export function bulkPick(
  group: MarkerGroup,
  on: ReadonlySet<number>,
  areas: ReadonlySet<number> | null,
  found: ReadonlySet<number>,
  closed: ReadonlySet<number>,
): BulkPick {
  const ns: number[] = []
  let skipped = 0
  for (let i = 0; i < group.length; i++) {
    if (!on.has(group.kind[i]!)) continue
    const area = group.area[i]!
    if (areas && area !== 0 && !areas.has(area)) continue
    const n = group.n[i]!
    if (found.has(n)) continue
    if (closed.has(n)) skipped++
    else ns.push(n)
  }
  return { ns, skipped }
}
