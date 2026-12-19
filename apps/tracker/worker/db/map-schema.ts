/**
 * The `gdt-map` database (binding MAP_DB; docs/plans/database-growth.md):
 * the interactive map's per-account state and the import id table, kept
 * apart from `gdt` by purpose. No foreign keys: `account_id` names a row of
 * `gdt`'s `genshin_accounts`, and every path that deletes an account (or a
 * user) deletes its rows here by hand (services/map-db.ts), with the nightly
 * maintenance sweeping what a failed delete left behind.
 * Migrations: `migrations-map/` (drizzle.map.config.ts).
 */

import { customType, index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

const bytes = customType<{ data: Uint8Array; driverData: ArrayBuffer | Uint8Array | number[] }>({
  dataType: () => 'blob',
  toDriver: (value) => value,
  fromDriver: (value) =>
    value instanceof Uint8Array
      ? value
      : Array.isArray(value)
        ? Uint8Array.from(value)
        : new Uint8Array(value),
})

/**
 * Map markers marked found by hand (docs/plans/interactive-map.md phase 3):
 * ONE row per account and scene, never a row per marker. `data` is the
 * marker numbers' blob of `@gdt/shared` map-marks.ts (format byte, then the
 * sorted numbers as varint gaps), `count` how many it holds. No history (the
 * map has no time travel) and no per-mark times.
 */
export const mapMarks = sqliteTable(
  'map_marks',
  {
    accountId: integer('account_id').notNull(),
    scene: integer('scene').notNull(),
    data: bytes('data').notNull(),
    count: integer('count').notNull().default(0),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.scene] })],
)

/**
 * HoYoLAB's map points to our marker numbers (WITHOUT ROWID, written by hand
 * in the migration): the translation behind `POST
 * /api/accounts/:id/map-marks/import`. `source` 'h' = HoYoLAB, `map` /
 * `point` its map and point ids, `n` our marker number, `scene` our scene of
 * that marker's map. The migration leaves it empty; the rows are in
 * self-host/map-import-ids.json (README "Map marks and chests"). Without rows
 * the import answers 503.
 */
export const mapImportIds = sqliteTable(
  'map_import_ids',
  {
    source: text('source').notNull(),
    map: integer('map').notNull(),
    point: integer('point').notNull(),
    n: integer('n').notNull(),
    scene: integer('scene').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.source, t.map, t.point] }),
    // The other way, for a point card's HoYoLAB guide (routes/map-guide.ts): our number to theirs.
    index('map_import_ids_n_idx').on(t.source, t.scene, t.n),
  ],
)

/**
 * The chests Capture saw on the map (`gi_chests`, `@gdt/shared` chests.ts):
 * ONE row per account and scene, every upload that carries `gi_chests`
 * merged in (latest wins per chest), never a row per chest and never per
 * snapshot. Scene 0 holds chests whose scene is still unknown. `count` /
 * `opened` are the blob's records and how many of them are opened;
 * `last_key` the fingerprint and capture time of the last upload merged
 * into this row (a re-upload of it is skipped unread).
 */
export const mapChests = sqliteTable(
  'map_chests',
  {
    accountId: integer('account_id').notNull(),
    scene: integer('scene').notNull(),
    data: bytes('data').notNull(),
    count: integer('count').notNull().default(0),
    opened: integer('opened').notNull().default(0),
    lastKey: text('last_key').notNull().default(''),
    updatedAt: integer('updated_at').notNull(),
    /**
     * 1 while this row's part is counted in the shared chest figures
     * (map_pool_*): every write of the row applies the difference between
     * its old part (when pooled) and its new one (when the owner shares) in
     * the same batch (services/map-pool.ts).
     */
    pooled: integer('pooled').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.scene] })],
)

/**
 * The world objects Capture saw (`gi_objects`, `@gdt/shared` map-objects.ts:
 * Seelie courts, monuments, torch puzzles, hourglasses, time trials, rock and
 * sand piles): ONE row per account and scene, every upload or live send that
 * carries them merged in (the newest sighting wins per object), never a row
 * per object. They only take wrong Found marks off markers. Scene 0 holds
 * objects whose scene is still unknown. `count` is the blob's records;
 * `last_key` the fingerprint of the last upload merged into this row (a
 * re-send of it is skipped).
 */
export const mapObjects = sqliteTable(
  'map_objects',
  {
    accountId: integer('account_id').notNull(),
    scene: integer('scene').notNull(),
    data: bytes('data').notNull(),
    count: integer('count').notNull().default(0),
    lastKey: text('last_key').notNull().default(''),
    updatedAt: integer('updated_at').notNull(),
    /**
     * 1 while this row's part is counted in the shared object list
     * (map_pool_objects, from 1.21.20): every write of the row applies the
     * difference between its old part (when pooled) and its new one (when
     * the owner shares) in the same batch (services/map-object-pool.ts).
     */
    pooled: integer('pooled').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.scene] })],
)

/**
 * The shared object list (from 1.21.20; `@gdt/shared` map-objects.ts
 * `objectContribution`): per scene and object (`object` = `group:config`),
 * how many pooled `map_objects` rows (one per account and scene) saw it;
 * family, gadget and position from the first report (kept). Objects seen by
 * POOL_OBJECT_MIN_ACCOUNTS accounts become map pins for everyone (GET
 * /api/map/objects/:scene). Totals only: nothing names an account, nothing
 * holds a state. WITHOUT ROWID, written by hand in the migration.
 */
export const mapPoolObjects = sqliteTable(
  'map_pool_objects',
  {
    scene: integer('scene').notNull(),
    object: text('object').notNull(),
    family: integer('family').notNull(),
    gadget: integer('gadget').notNull().default(0),
    x: integer('x').notNull(),
    y: integer('y').notNull(),
    z: integer('z').notNull(),
    seen: integer('seen').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.scene, t.object] })],
)

/**
 * The shared chest figures ("From players", `@gdt/shared` map-pool.ts):
 * per scene and chest (`chest` = the store's key string `group:config`),
 * how many pooled rows saw it and opened it; position and gadget from the
 * first report (kept). Totals only: nothing names an account. WITHOUT
 * ROWID, written by hand in the migration.
 */
export const mapPoolChests = sqliteTable(
  'map_pool_chests',
  {
    scene: integer('scene').notNull(),
    chest: text('chest').notNull(),
    x: integer('x'),
    y: integer('y'),
    z: integer('z'),
    gadget: integer('gadget'),
    seen: integer('seen').notNull().default(0),
    opened: integer('opened').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.scene, t.chest] })],
)

/**
 * What the pooled openings of a chest gave, per item (weapons one item -2,
 * artifacts one item -1): `n` openings that had it, `total` the amounts
 * summed, `lo` / `hi` the lowest and highest amount in one opening (never
 * shrinking back when a report leaves); a row whose `n` falls to 0 is
 * deleted. WITHOUT ROWID, written by hand in the migration.
 */
export const mapPoolItems = sqliteTable(
  'map_pool_items',
  {
    scene: integer('scene').notNull(),
    chest: text('chest').notNull(),
    item: integer('item').notNull(),
    n: integer('n').notNull().default(0),
    total: integer('total').notNull().default(0),
    lo: integer('lo').notNull(),
    hi: integer('hi').notNull(),
  },
  (t) => [primaryKey({ columns: [t.scene, t.chest, t.item] })],
)

/**
 * The chest types' figures (`GET /api/map/pool/types`, `@gdt/shared`
 * map-pool.ts): per scene, gadget id and look (chestLook), how many pooled
 * Capture openings with drops (`openings`) and how many pooled rows, one per
 * account and scene, had at least one (`players`). Kept like the pool above
 * (the difference of a row's part, in the row's own batch); a row whose
 * `openings` falls to 0 is deleted. Totals only. WITHOUT ROWID, written by
 * hand in the migration.
 */
export const mapPoolTypes = sqliteTable(
  'map_pool_types',
  {
    scene: integer('scene').notNull(),
    gadget: integer('gadget').notNull(),
    look: integer('look').notNull(),
    openings: integer('openings').notNull().default(0),
    players: integer('players').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.scene, t.gadget, t.look] })],
)

/**
 * What a chest type's openings gave, per pooled item (weapons -2, artifacts
 * -1) and amount bucket (`poolBucket`: exact under 100, else by the first two
 * digits): `n` openings whose amount fell in it, `total` their amounts
 * summed; a row whose `n` falls to 0 is deleted. WITHOUT ROWID, written by
 * hand in the migration.
 */
export const mapPoolAmounts = sqliteTable(
  'map_pool_amounts',
  {
    scene: integer('scene').notNull(),
    gadget: integer('gadget').notNull(),
    look: integer('look').notNull(),
    item: integer('item').notNull(),
    bucket: integer('bucket').notNull(),
    n: integer('n').notNull().default(0),
    total: integer('total').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.scene, t.gadget, t.look, t.item, t.bucket] })],
)

/**
 * Reports on map points (from 1.21.24; `@gdt/shared` map-reports.ts, routes
 * worker/routes/map-reports.ts): a signed-in player says a pin is wrong and
 * staff (`map.comments`) come back to it later. `user_id` names a row of
 * `gdt`'s `users`, `account_id` the Genshin account the map was showing
 * (null for none); `point_id` is in the comments' id space, `source` says
 * which (marker, chest, object, point), `kind` the marker kind (`m<id>`) or
 * the game point's kind. `x`/`z` whole game units, `floor` the floor shown.
 * `context` a small JSON of what the card showed (at most 2 KB). A second
 * report of the same point by the same user within 24 hours replaces their
 * open one. Deleted with the user (by user id) and with the account (by
 * account id), the nightly sweep taking what a failed delete left.
 */
export const mapReports = sqliteTable(
  'map_reports',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    createdAt: integer('created_at').notNull(),
    userId: integer('user_id').notNull(),
    accountId: integer('account_id'),
    scene: integer('scene').notNull(),
    pointId: integer('point_id').notNull(),
    source: text('source').notNull(),
    kind: text('kind').notNull(),
    x: integer('x').notNull(),
    z: integer('z').notNull(),
    floor: integer('floor'),
    reason: text('reason').notNull(),
    note: text('note').notNull().default(''),
    context: text('context').notNull().default('{}'),
    status: text('status').notNull().default('open'),
    doneBy: integer('done_by'),
    doneAt: integer('done_at'),
  },
  (t) => [
    index('map_reports_status_idx').on(t.status, t.createdAt),
    index('map_reports_user_point_idx').on(t.userId, t.scene, t.pointId),
    index('map_reports_account_idx').on(t.accountId),
  ],
)
