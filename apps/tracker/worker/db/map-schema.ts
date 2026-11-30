/**
 * The `gdt-map` database (binding MAP_DB; docs/plans/database-growth.md):
 * the interactive map's per-account state and the import id table, kept
 * apart from `gdt` by purpose. No foreign keys: `account_id` names a row of
 * `gdt`'s `genshin_accounts`, and every path that deletes an account (or a
 * user) deletes its rows here by hand (services/map-db.ts), with the nightly
 * maintenance sweeping what a failed delete left behind.
 * Migrations: `migrations-map/` (drizzle.map.config.ts).
 */

import { customType, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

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
 * that marker's map. Shipped empty: the operator fills it from gi-cdn's
 * private id map (`pnpm run markers-import-ids`); without rows the import
 * answers 503.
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
  (t) => [primaryKey({ columns: [t.source, t.map, t.point] })],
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
  },
  (t) => [primaryKey({ columns: [t.accountId, t.scene] })],
)
