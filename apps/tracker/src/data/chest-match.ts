/**
 * The position matching of the map's stored chests to seed markers
 * (data/map-chests.ts re-exports it), on plain columns so the decode worker
 * runs it as well as the page: no imports, nothing but numbers in and out.
 */

/**
 * A chest and a marker are one when they are at most this far apart (game
 * units, x/z). 12 until 2026-12-09: on a real account 9 chests then sat
 * 12-14.4 units from their marker of the same kind and were shown as chests
 * of their own (one of them the user's report); nothing more matched between
 * 16 and 20, and the nearest-by-far and mutual rules still decide.
 */
export const CHEST_MATCH_DISTANCE = 16

/** The grid's cell: twice the match distance, so the 3×3 cells around a spot hold all within it twice over. */
const CELL = CHEST_MATCH_DISTANCE * 2

const cellKey = (cx: number, cz: number) => (cx + 0x8000) * 0x10000 + (cz + 0x8000)

/** Positions bucketed by cell. */
function grid(x: ArrayLike<number>, z: ArrayLike<number>) {
  const cells = new Map<number, number[]>()
  for (let i = 0; i < x.length; i++) {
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

/** The candidate markers of a map as flat columns (every floor). */
export interface ChestCandidates {
  n: Int32Array
  x: Float32Array
  z: Float32Array
  /** The marker file's floor value (0 the surface). */
  floor: Int32Array
}

/** The match as columns: marker `marker[i]` is record `chest[i]`; `own` the records no marker took, ascending. */
export interface ChestMatchColumns {
  marker: Int32Array
  chest: Int32Array
  own: Int32Array
}

/**
 * Matches chests at (`cx`, `cz`) to markers by position only (never by tier:
 * Capture's `tier` is the gadget's model level), over every floor at once.
 * Chest c and marker m are one when m is c's nearest marker (at an equal
 * distance the surface one, then the first), c is m's nearest chest (ties:
 * the first), they are at most CHEST_MATCH_DISTANCE apart in x/z, and the
 * next-nearest marker ON m's FLOOR is at least twice as far as m (and not
 * on the same spot): a chest between two markers of one floor stays
 * unmatched rather than taking the wrong one, while markers stacked on
 * other floors (the same x/z underground) never stop it.
 *
 * With `weight` (the players' pool chests: how many accounts saw each), the
 * last rule is weighed instead: of the chests whose own side picks marker m,
 * m takes the one of the most weight, distance only breaking ties (then the
 * first). A lone chest at the marker's very spot does not take it from one
 * several accounts saw a few units away.
 */
export function matchChestColumns(
  cx: ArrayLike<number>,
  cz: ArrayLike<number>,
  markers: ChestCandidates,
  weight?: ArrayLike<number>,
): ChestMatchColumns {
  const count = cx.length
  const marker: number[] = []
  const chest: number[] = []
  const own: number[] = []
  if (!count) return { marker: new Int32Array(), chest: new Int32Array(), own: new Int32Array() }
  const markerCells = grid(markers.x, markers.z)
  const chestCells = grid(cx, cz)
  const limit = CHEST_MATCH_DISTANCE * CHEST_MATCH_DISTANCE
  // Each chest's marker by its own side of the rules (-1: none), and how far.
  const pick = new Int32Array(count).fill(-1)
  const dist = new Float64Array(count)
  for (let c = 0; c < count; c++) {
    const x = cx[c]!
    const z = cz[c]!
    // The nearest marker (an equal distance: the surface's, then the first).
    let best = -1
    let d1 = Infinity
    around(markerCells, x, z, (m) => {
      const dx = markers.x[m]! - x
      const dz = markers.z[m]! - z
      const d = dx * dx + dz * dz
      if (d < d1 || (d === d1 && markers.floor[m] === 0 && markers.floor[best]! !== 0)) {
        d1 = d
        best = m
      }
    })
    let taken = best >= 0 && d1 <= limit
    if (taken) {
      // The next-nearest on the nearest's floor (squared): twice as far = four times.
      const floor = markers.floor[best]!
      let d2 = Infinity
      around(markerCells, x, z, (m) => {
        if (m === best || markers.floor[m] !== floor) return
        const dx = markers.x[m]! - x
        const dz = markers.z[m]! - z
        const d = dx * dx + dz * dz
        if (d < d2) d2 = d
      })
      taken = d2 >= 4 * d1 && d2 > 0
    }
    if (taken) {
      pick[c] = best
      dist[c] = d1
    }
  }
  // With weights: each marker's chest among those that picked it, the most
  // weight first, then the nearest, then the first.
  const winner = new Map<number, number>()
  if (weight) {
    for (let c = 0; c < count; c++) {
      const m = pick[c]!
      if (m < 0) continue
      const held = winner.get(m)
      if (
        held === undefined ||
        weight[c]! > weight[held]! ||
        (weight[c] === weight[held] && dist[c]! < dist[held]!)
      ) {
        winner.set(m, c)
      }
    }
  }
  for (let c = 0; c < count; c++) {
    const best = pick[c]!
    let mine = false
    if (best >= 0 && weight) mine = winner.get(best) === c
    else if (best >= 0) {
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
      mine = near === c
    }
    if (mine) {
      marker.push(markers.n[best]!)
      chest.push(c)
    } else own.push(c)
  }
  return {
    marker: Int32Array.from(marker),
    chest: Int32Array.from(chest),
    own: Int32Array.from(own),
  }
}
