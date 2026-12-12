/**
 * Repairs of the chests' shared figures (services/map-pool.ts), run off
 * Cloudflare by `pnpm --filter @gdt/tracker admin:pool` (scripts/pool.ts):
 *
 * - reconcilePool: every `map_chests` row whose `pooled` differs from its
 *   owner's switch goes through the switch's own row reconcile
 *   (reconcileRow). This counts the rows 1.21.1 / 1.21.2 wrote (`pooled`
 *   0 while their owners share) and finishes a switch whose reconcile died.
 * - rebuildPool: what the four pool tables should hold (per chest:
 *   `map_pool_chests`, `map_pool_items`; per chest type: `map_pool_types`,
 *   `map_pool_amounts`), computed scene by scene from every `pooled = 1`
 *   row, and only the differences written (counts, `lo` / `hi`, position and
 *   gadget). Repair after a rollback to a Worker older than 1.21.3 (which
 *   writes and deletes chest rows without the pool) or than the version that
 *   ships the chest types (which writes them without the type figures), or
 *   after a vandal's rows were taken out.
 *
 * - reconcileObjectPool / rebuildObjectPool: the same for the world objects'
 *   shared list (`map_objects` rows, `map_pool_objects`, from 1.21.20).
 *
 * All are dry runs unless `apply`. A scene's rebuild is written in one batch
 * guarded on the scene's pooled rows being what was read (a write meanwhile
 * rolls it back and the scene is read again), so it can run beside live
 * traffic. Prints nothing per player: counts only.
 */

import {
  decodeChestStore,
  decodeObjectStore,
  objectContribution,
  sceneContribution,
  typeSums,
} from '@gdt/shared'
import { blobBytes } from '../lib/blob-bytes'
import { isObjectGuardConflict, reconcileObjectRow } from './map-object-pool'
import { isPoolConflict, jsonPieces, reconcileRow } from './map-pool'

export interface ReconcileReport {
  /** Rows whose `pooled` differs from the owner's switch. */
  differ: number
  /** Of those, brought to the switch (apply only). */
  changed: number
  /** Rows of accounts gdt no longer has (left to the nightly orphan sweep). */
  orphans: number
  /** Rows that could not be read, could not be won (busy) or failed. */
  skipped: number
}

/** Rows read per page. */
const PAGE = 500

/** Every row whose `pooled` differs from its owner's switch, brought to it when `apply`. */
export async function reconcilePool(
  main: D1Database,
  map: D1Database,
  options: { apply?: boolean } = {},
): Promise<ReconcileReport> {
  const report: ReconcileReport = { differ: 0, changed: 0, orphans: 0, skipped: 0 }
  let after: [number, number] = [0, -1]
  for (;;) {
    const { results } = await map
      .prepare(
        `SELECT account_id, scene, pooled FROM map_chests
          WHERE account_id > ?1 OR (account_id = ?1 AND scene > ?2)
          ORDER BY account_id, scene LIMIT ?3`,
      )
      .bind(after[0], after[1], PAGE)
      .all<{ account_id: number; scene: number; pooled: number }>()
    if (results.length === 0) return report
    const last = results[results.length - 1]!
    after = [Number(last.account_id), Number(last.scene)]
    const ids = [...new Set(results.map((r) => Number(r.account_id)))]
    const { results: owners } = await main
      .prepare(
        `SELECT a.id AS id, COALESCE(json_extract(u.settings, '$.mapShare'), 1) AS share
           FROM genshin_accounts AS a JOIN users AS u ON u.id = a.user_id
          WHERE a.id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(JSON.stringify(ids))
      .all<{ id: number; share: number }>()
    const share = new Map(owners.map((o) => [Number(o.id), Number(o.share) === 1 ? 1 : 0]))
    for (const row of results) {
      const accountId = Number(row.account_id)
      const want = share.get(accountId)
      if (want === undefined) {
        report.orphans++
        continue
      }
      if (Number(row.pooled) === want) continue
      report.differ++
      if (!options.apply) continue
      try {
        const outcome = await reconcileRow(map, accountId, Number(row.scene), want as 0 | 1)
        if (outcome === 'changed') report.changed++
        else if (outcome !== 'same') report.skipped++
      } catch (error) {
        console.warn('pool_reconcile_failed', JSON.stringify({ accountId }), String(error))
        report.skipped++
      }
    }
  }
}

export interface RebuildReport {
  scenes: number
  /** Pool chest rows that differ from the pooled rows (wrong, missing or extra). */
  chests: number
  /** Pool item rows that differ. */
  items: number
  /** Chest type rows (`map_pool_types`) that differ. */
  types: number
  /** Chest type amount rows (`map_pool_amounts`) that differ. */
  amounts: number
  /** Scenes left as they are: a pooled row this code cannot read, or busy three times. */
  skipped: number[]
}

interface ChestWant {
  seen: number
  opened: number
  /** Every position and gadget the rows report, in account order: [x, y, z, gadget]. */
  places: [number, number, number, number][]
}

interface ItemWant {
  n: number
  total: number
  lo: number
  hi: number
}

/** The rows' fingerprint the scene's write is guarded on: a write meanwhile changes it. */
interface Fingerprint {
  count: number
  ids: number
  bytes: number
  times: number
}

const FINGERPRINT_SQL = `SELECT count(*) AS count, COALESCE(sum(account_id), 0) AS ids,
    COALESCE(sum(length(data)), 0) AS bytes, COALESCE(sum(updated_at % 1000000007), 0) AS times
  FROM map_chests WHERE scene = ?1 AND pooled = 1`

const TRIES = 3

/**
 * Both pool tables recomputed from the `pooled = 1` rows, scene by scene
 * (`scenes` to limit it), the differences written when `apply`.
 */
export async function rebuildPool(
  map: D1Database,
  options: { apply?: boolean; scenes?: number[] } = {},
): Promise<RebuildReport> {
  let scenes = options.scenes
  if (!scenes) {
    const { results } = await map
      .prepare(
        `SELECT scene FROM map_chests WHERE pooled = 1 UNION SELECT scene FROM map_pool_chests
         UNION SELECT scene FROM map_pool_items UNION SELECT scene FROM map_pool_types
         UNION SELECT scene FROM map_pool_amounts ORDER BY 1`,
      )
      .all<{ scene: number }>()
    scenes = results.map((r) => Number(r.scene))
  }
  const report: RebuildReport = {
    scenes: scenes.length,
    chests: 0,
    items: 0,
    types: 0,
    amounts: 0,
    skipped: [],
  }
  for (const scene of scenes) {
    let done = false
    for (let attempt = 0; attempt < TRIES && !done; attempt++) {
      const outcome = await rebuildScene(map, scene, options.apply ?? false)
      if (outcome === 'unreadable') break
      if (outcome === 'busy') continue
      report.chests += outcome.chests
      report.items += outcome.items
      report.types += outcome.types
      report.amounts += outcome.amounts
      done = true
    }
    if (!done) report.skipped.push(scene)
  }
  return report
}

async function rebuildScene(
  map: D1Database,
  scene: number,
  apply: boolean,
): Promise<RebuildCounts | 'unreadable' | 'busy'> {
  const chests = new Map<string, ChestWant>()
  const items = new Map<string, ItemWant>()
  /** `gadget:look` → [openings, players]. */
  const types = new Map<string, [number, number]>()
  /** `gadget:look:item:bucket` → [n, total]. */
  const amounts = new Map<string, [number, number]>()
  const print: Fingerprint = { count: 0, ids: 0, bytes: 0, times: 0 }
  let after = 0
  for (;;) {
    const { results } = await map
      .prepare(
        `SELECT account_id, data, updated_at FROM map_chests
          WHERE scene = ?1 AND pooled = 1 AND account_id > ?2 ORDER BY account_id LIMIT 100`,
      )
      .bind(scene, after)
      .all<{ account_id: number; data: unknown; updated_at: number }>()
    if (results.length === 0) break
    after = Number(results[results.length - 1]!.account_id)
    for (const row of results) {
      const data = blobBytes(row.data)
      print.count++
      print.ids += Number(row.account_id)
      print.bytes += data.length
      print.times += Number(row.updated_at) % 1_000_000_007
      const records = decodeChestStore(data)
      if (records === null) {
        console.warn('pool_rebuild_unreadable', JSON.stringify({ scene }))
        return 'unreadable'
      }
      const parts = sceneContribution(scene, records)
      for (const [key, sum] of typeSums(parts)) {
        const want = types.get(key) ?? [0, 0]
        types.set(key, [want[0] + sum.openings, want[1] + 1])
        for (const [k, [n, total]] of sum.amounts) {
          const got = amounts.get(`${key}:${k}`) ?? [0, 0]
          amounts.set(`${key}:${k}`, [got[0] + n, got[1] + total])
        }
      }
      for (const [chest, part] of parts) {
        const want = chests.get(chest) ?? { seen: 0, opened: 0, places: [] }
        want.seen += part.seen
        want.opened += part.opened
        want.places.push([part.x, part.y, part.z, part.gadget])
        chests.set(chest, want)
        for (const [item, amount] of part.items) {
          const key = `${chest}|${item}`
          const got = items.get(key)
          if (got) {
            got.n++
            got.total += amount
            got.lo = Math.min(got.lo, amount)
            got.hi = Math.max(got.hi, amount)
          } else items.set(key, { n: 1, total: amount, lo: amount, hi: amount })
        }
      }
    }
  }
  const [heldChests, heldItems, heldTypes, heldAmounts] = await map.batch<Record<string, unknown>>([
    map
      .prepare('SELECT chest, x, y, z, gadget, seen, opened FROM map_pool_chests WHERE scene = ?1')
      .bind(scene),
    map
      .prepare('SELECT chest, item, n, total, lo, hi FROM map_pool_items WHERE scene = ?1')
      .bind(scene),
    map
      .prepare('SELECT gadget, look, openings, players FROM map_pool_types WHERE scene = ?1')
      .bind(scene),
    map
      .prepare('SELECT gadget, look, item, bucket, n, total FROM map_pool_amounts WHERE scene = ?1')
      .bind(scene),
  ])
  const chestUpserts: unknown[][] = []
  const chestDeletes: unknown[][] = []
  const held = new Map(heldChests!.results.map((r) => [String(r.chest), r]))
  for (const [chest, want] of chests) {
    const row = held.get(chest)
    const place = row
      ? want.places.find(
          (p) =>
            p[0] === Number(row.x) &&
            p[1] === Number(row.y) &&
            p[2] === Number(row.z) &&
            p[3] === Number(row.gadget),
        )
      : undefined
    if (row && place && Number(row.seen) === want.seen && Number(row.opened) === want.opened) {
      continue
    }
    // A place a row reports: the stored one when some row reports it, else the first row's.
    const [x, y, z, gadget] = place ?? want.places[0]!
    chestUpserts.push([scene, chest, x, y, z, gadget, want.seen, want.opened])
  }
  for (const chest of held.keys()) if (!chests.has(chest)) chestDeletes.push([scene, chest])

  const itemUpserts: unknown[][] = []
  const itemDeletes: unknown[][] = []
  const heldItemKeys = new Set<string>()
  for (const row of heldItems!.results) {
    const key = `${row.chest}|${row.item}`
    heldItemKeys.add(key)
    const want = items.get(key)
    if (!want) {
      itemDeletes.push([scene, String(row.chest), Number(row.item)])
      continue
    }
    if (
      Number(row.n) !== want.n ||
      Number(row.total) !== want.total ||
      Number(row.lo) !== want.lo ||
      Number(row.hi) !== want.hi
    ) {
      itemUpserts.push(itemRow(scene, key, want))
    }
  }
  for (const [key, want] of items) {
    if (!heldItemKeys.has(key)) itemUpserts.push(itemRow(scene, key, want))
  }

  const typeRows = diffRows(
    scene,
    types,
    heldTypes!.results.map((r) => [
      `${r.gadget}:${r.look}`,
      [Number(r.openings), Number(r.players)],
    ]),
  )
  const amountRows = diffRows(
    scene,
    amounts,
    heldAmounts!.results.map((r) => [
      `${r.gadget}:${r.look}:${r.item}:${r.bucket}`,
      [Number(r.n), Number(r.total)],
    ]),
  )

  const outcome: RebuildCounts = {
    chests: chestUpserts.length + chestDeletes.length,
    items: itemUpserts.length + itemDeletes.length,
    types: typeRows.upserts.length + typeRows.deletes.length,
    amounts: amountRows.upserts.length + amountRows.deletes.length,
  }
  if (
    !apply ||
    (outcome.chests === 0 && outcome.items === 0 && outcome.types === 0 && outcome.amounts === 0)
  ) {
    return outcome
  }
  const statements: D1PreparedStatement[] = [
    // The guard: a pooled row written meanwhile fails this insert (no key), and the batch.
    map
      .prepare(
        `INSERT INTO map_pool_chests (scene, chest, x, y, z, gadget, seen, opened)
         SELECT NULL, NULL, NULL, NULL, NULL, NULL, 0, 0 FROM (${FINGERPRINT_SQL.replace('?1', '?5')}) AS f
          WHERE NOT (f.count = ?1 AND f.ids = ?2 AND f.bytes = ?3 AND f.times = ?4)`,
      )
      .bind(print.count, print.ids, print.bytes, print.times, scene),
  ]
  for (const piece of chestUpserts.length ? jsonPieces(chestUpserts) : []) {
    statements.push(
      map
        .prepare(
          `INSERT INTO map_pool_chests (scene, chest, x, y, z, gadget, seen, opened)
           SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2, j.value ->> 3, j.value ->> 4,
                  j.value ->> 5, j.value ->> 6, j.value ->> 7
             FROM json_each(?1) AS j WHERE true
           ON CONFLICT (scene, chest) DO UPDATE SET x = excluded.x, y = excluded.y,
             z = excluded.z, gadget = excluded.gadget, seen = excluded.seen,
             opened = excluded.opened`,
        )
        .bind(piece),
    )
  }
  for (const piece of chestDeletes.length ? jsonPieces(chestDeletes) : []) {
    statements.push(
      map
        .prepare(
          `DELETE FROM map_pool_chests WHERE (scene, chest) IN
             (SELECT j.value ->> 0, j.value ->> 1 FROM json_each(?1) AS j)`,
        )
        .bind(piece),
    )
  }
  for (const piece of itemUpserts.length ? jsonPieces(itemUpserts) : []) {
    statements.push(
      map
        .prepare(
          `INSERT INTO map_pool_items (scene, chest, item, n, total, lo, hi)
           SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2, j.value ->> 3, j.value ->> 4,
                  j.value ->> 5, j.value ->> 6
             FROM json_each(?1) AS j WHERE true
           ON CONFLICT (scene, chest, item) DO UPDATE SET n = excluded.n,
             total = excluded.total, lo = excluded.lo, hi = excluded.hi`,
        )
        .bind(piece),
    )
  }
  for (const piece of itemDeletes.length ? jsonPieces(itemDeletes) : []) {
    statements.push(
      map
        .prepare(
          `DELETE FROM map_pool_items WHERE (scene, chest, item) IN
             (SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2 FROM json_each(?1) AS j)`,
        )
        .bind(piece),
    )
  }
  for (const piece of typeRows.upserts.length ? jsonPieces(typeRows.upserts) : []) {
    statements.push(
      map
        .prepare(
          `INSERT INTO map_pool_types (scene, gadget, look, openings, players)
           SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2, j.value ->> 3, j.value ->> 4
             FROM json_each(?1) AS j WHERE true
           ON CONFLICT (scene, gadget, look) DO UPDATE SET openings = excluded.openings,
             players = excluded.players`,
        )
        .bind(piece),
    )
  }
  for (const piece of typeRows.deletes.length ? jsonPieces(typeRows.deletes) : []) {
    statements.push(
      map
        .prepare(
          `DELETE FROM map_pool_types WHERE (scene, gadget, look) IN
             (SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2 FROM json_each(?1) AS j)`,
        )
        .bind(piece),
    )
  }
  for (const piece of amountRows.upserts.length ? jsonPieces(amountRows.upserts) : []) {
    statements.push(
      map
        .prepare(
          `INSERT INTO map_pool_amounts (scene, gadget, look, item, bucket, n, total)
           SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2, j.value ->> 3, j.value ->> 4,
                  j.value ->> 5, j.value ->> 6
             FROM json_each(?1) AS j WHERE true
           ON CONFLICT (scene, gadget, look, item, bucket) DO UPDATE SET n = excluded.n,
             total = excluded.total`,
        )
        .bind(piece),
    )
  }
  for (const piece of amountRows.deletes.length ? jsonPieces(amountRows.deletes) : []) {
    statements.push(
      map
        .prepare(
          `DELETE FROM map_pool_amounts WHERE (scene, gadget, look, item, bucket) IN
             (SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2, j.value ->> 3, j.value ->> 4
                FROM json_each(?1) AS j)`,
        )
        .bind(piece),
    )
  }
  try {
    await map.batch(statements)
  } catch (error) {
    if (isPoolConflict(error)) return 'busy'
    throw error
  }
  return outcome
}

interface RebuildCounts {
  chests: number
  items: number
  types: number
  amounts: number
}

/**
 * Rows keyed by `a:b:…` (numbers) whose two counts differ from the held
 * ones: the upserts ([scene, …key, first, second]) and the held keys no
 * pooled row gives any more (deletes: [scene, …key]).
 */
function diffRows(
  scene: number,
  want: ReadonlyMap<string, [number, number]>,
  held: [string, [number, number]][],
): { upserts: unknown[][]; deletes: unknown[][] } {
  const upserts: unknown[][] = []
  const deletes: unknown[][] = []
  const keyOf = (key: string) => key.split(':').map(Number)
  const seen = new Set<string>()
  for (const [key, [a, b]] of held) {
    seen.add(key)
    const w = want.get(key)
    if (!w) deletes.push([scene, ...keyOf(key)])
    else if (w[0] !== a || w[1] !== b) upserts.push([scene, ...keyOf(key), ...w])
  }
  for (const [key, w] of want) if (!seen.has(key)) upserts.push([scene, ...keyOf(key), ...w])
  return { upserts, deletes }
}

function itemRow(scene: number, key: string, want: ItemWant): unknown[] {
  const at = key.lastIndexOf('|')
  return [scene, key.slice(0, at), Number(key.slice(at + 1)), want.n, want.total, want.lo, want.hi]
}

// ------------------------------------------------------------------ the shared object list (1.21.20)

/**
 * Every `map_objects` row whose `pooled` differs from its owner's switch,
 * brought to it when `apply` (services/map-object-pool.ts reconcileObjectRow).
 * Run once after 1.21.20 goes out: every row written before has `pooled` 0,
 * and this counts the rows of every owner who shares.
 */
export async function reconcileObjectPool(
  main: D1Database,
  map: D1Database,
  options: { apply?: boolean } = {},
): Promise<ReconcileReport> {
  const report: ReconcileReport = { differ: 0, changed: 0, orphans: 0, skipped: 0 }
  let after: [number, number] = [0, -1]
  for (;;) {
    const { results } = await map
      .prepare(
        `SELECT account_id, scene, pooled FROM map_objects
          WHERE account_id > ?1 OR (account_id = ?1 AND scene > ?2)
          ORDER BY account_id, scene LIMIT ?3`,
      )
      .bind(after[0], after[1], PAGE)
      .all<{ account_id: number; scene: number; pooled: number }>()
    if (results.length === 0) return report
    const last = results[results.length - 1]!
    after = [Number(last.account_id), Number(last.scene)]
    const ids = [...new Set(results.map((r) => Number(r.account_id)))]
    const { results: owners } = await main
      .prepare(
        `SELECT a.id AS id, COALESCE(json_extract(u.settings, '$.mapShare'), 1) AS share
           FROM genshin_accounts AS a JOIN users AS u ON u.id = a.user_id
          WHERE a.id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(JSON.stringify(ids))
      .all<{ id: number; share: number }>()
    const share = new Map(owners.map((o) => [Number(o.id), Number(o.share) === 1 ? 1 : 0]))
    for (const row of results) {
      const accountId = Number(row.account_id)
      const want = share.get(accountId)
      if (want === undefined) {
        report.orphans++
        continue
      }
      if (Number(row.pooled) === want) continue
      report.differ++
      if (!options.apply) continue
      try {
        const outcome = await reconcileObjectRow(map, accountId, Number(row.scene), want as 0 | 1)
        if (outcome === 'changed') report.changed++
        else if (outcome !== 'same') report.skipped++
      } catch (error) {
        console.warn('object_pool_reconcile_failed', JSON.stringify({ accountId }), String(error))
        report.skipped++
      }
    }
  }
}

export interface ObjectRebuildReport {
  scenes: number
  /** `map_pool_objects` rows that differ from the pooled rows (wrong, missing or extra). */
  objects: number
  /** Scenes left as they are: a pooled row this code cannot read, or busy three times. */
  skipped: number[]
}

const OBJECT_FINGERPRINT_SQL = `SELECT count(*) AS count, COALESCE(sum(account_id), 0) AS ids,
    COALESCE(sum(length(data)), 0) AS bytes, COALESCE(sum(updated_at % 1000000007), 0) AS times
  FROM map_objects WHERE scene = ?1 AND pooled = 1`

/**
 * `map_pool_objects` recomputed from the `pooled = 1` object rows, scene by
 * scene (`scenes` to limit it), the differences written when `apply`, each
 * scene in one batch guarded on its pooled rows being what was read. Repair
 * after a rollback to a Worker older than 1.21.20 (which writes and deletes
 * object rows without the list).
 */
export async function rebuildObjectPool(
  map: D1Database,
  options: { apply?: boolean; scenes?: number[] } = {},
): Promise<ObjectRebuildReport> {
  let scenes = options.scenes
  if (!scenes) {
    const { results } = await map
      .prepare(
        `SELECT scene FROM map_objects WHERE pooled = 1 AND scene > 0
         UNION SELECT scene FROM map_pool_objects ORDER BY 1`,
      )
      .all<{ scene: number }>()
    scenes = results.map((r) => Number(r.scene))
  }
  const report: ObjectRebuildReport = { scenes: scenes.length, objects: 0, skipped: [] }
  for (const scene of scenes) {
    let done = false
    for (let attempt = 0; attempt < TRIES && !done; attempt++) {
      const outcome = await rebuildObjectScene(map, scene, options.apply ?? false)
      if (outcome === 'unreadable') break
      if (outcome === 'busy') continue
      report.objects += outcome
      done = true
    }
    if (!done) report.skipped.push(scene)
  }
  return report
}

async function rebuildObjectScene(
  map: D1Database,
  scene: number,
  apply: boolean,
): Promise<number | 'unreadable' | 'busy'> {
  /** key → seen and every place the rows report: [family, gadget, x, y, z]. */
  const want = new Map<
    string,
    { seen: number; places: [number, number, number, number, number][] }
  >()
  const print: Fingerprint = { count: 0, ids: 0, bytes: 0, times: 0 }
  let after = 0
  for (;;) {
    const { results } = await map
      .prepare(
        `SELECT account_id, data, updated_at FROM map_objects
          WHERE scene = ?1 AND pooled = 1 AND account_id > ?2 ORDER BY account_id LIMIT 100`,
      )
      .bind(scene, after)
      .all<{ account_id: number; data: unknown; updated_at: number }>()
    if (results.length === 0) break
    after = Number(results[results.length - 1]!.account_id)
    for (const row of results) {
      const data = blobBytes(row.data)
      print.count++
      print.ids += Number(row.account_id)
      print.bytes += data.length
      print.times += Number(row.updated_at) % 1_000_000_007
      const records = decodeObjectStore(data)
      if (records === null) {
        console.warn('object_pool_rebuild_unreadable', JSON.stringify({ scene }))
        return 'unreadable'
      }
      for (const [key, part] of objectContribution(scene, records)) {
        const held = want.get(key) ?? { seen: 0, places: [] }
        held.seen++
        held.places.push([part.family, part.gadget, part.x, part.y, part.z])
        want.set(key, held)
      }
    }
  }
  const { results: heldRows } = await map
    .prepare('SELECT object, family, gadget, x, y, z, seen FROM map_pool_objects WHERE scene = ?1')
    .bind(scene)
    .all<Record<string, unknown>>()
  const held = new Map(heldRows.map((r) => [String(r.object), r]))
  const upserts: unknown[][] = []
  const deletes: unknown[][] = []
  for (const [key, w] of want) {
    const row = held.get(key)
    const place = row
      ? w.places.find(
          (p) =>
            p[0] === Number(row.family) &&
            p[1] === Number(row.gadget) &&
            p[2] === Number(row.x) &&
            p[3] === Number(row.y) &&
            p[4] === Number(row.z),
        )
      : undefined
    if (row && place && Number(row.seen) === w.seen) continue
    const [family, gadget, x, y, z] = place ?? w.places[0]!
    upserts.push([scene, key, family, gadget, x, y, z, w.seen])
  }
  for (const key of held.keys()) if (!want.has(key)) deletes.push([scene, key])
  const outcome = upserts.length + deletes.length
  if (!apply || outcome === 0) return outcome
  const statements: D1PreparedStatement[] = [
    // The guard: a pooled row written meanwhile fails this insert (no account), and the batch.
    map
      .prepare(
        `INSERT INTO map_objects (account_id, scene, data, count, last_key, updated_at)
         SELECT NULL, 0, x'', 0, '', 0 FROM (${OBJECT_FINGERPRINT_SQL.replace('?1', '?5')}) AS f
          WHERE NOT (f.count = ?1 AND f.ids = ?2 AND f.bytes = ?3 AND f.times = ?4)`,
      )
      .bind(print.count, print.ids, print.bytes, print.times, scene),
  ]
  for (const piece of upserts.length ? jsonPieces(upserts) : []) {
    statements.push(
      map
        .prepare(
          `INSERT INTO map_pool_objects (scene, object, family, gadget, x, y, z, seen)
           SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2, j.value ->> 3, j.value ->> 4,
                  j.value ->> 5, j.value ->> 6, j.value ->> 7
             FROM json_each(?1) AS j WHERE true
           ON CONFLICT (scene, object) DO UPDATE SET family = excluded.family,
             gadget = excluded.gadget, x = excluded.x, y = excluded.y, z = excluded.z,
             seen = excluded.seen`,
        )
        .bind(piece),
    )
  }
  for (const piece of deletes.length ? jsonPieces(deletes) : []) {
    statements.push(
      map
        .prepare(
          `DELETE FROM map_pool_objects WHERE (scene, object) IN
             (SELECT j.value ->> 0, j.value ->> 1 FROM json_each(?1) AS j)`,
        )
        .bind(piece),
    )
  }
  try {
    await map.batch(statements)
  } catch (error) {
    if (isObjectGuardConflict(error)) return 'busy'
    throw error
  }
  return outcome
}
