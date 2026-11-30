-- The `gdt-map` database (binding MAP_DB, worker/db/map-schema.ts): the map's
-- tables, kept apart from `gdt` by purpose. No foreign keys: `account_id` names
-- a `gdt` account, deleted by hand (services/map-db.ts). These three tables
-- were never deployed in `gdt` (they were its 0045-0047 in development only).
CREATE TABLE `map_chests` (
	`account_id` integer NOT NULL,
	`scene` integer NOT NULL,
	`data` blob NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	`opened` integer DEFAULT 0 NOT NULL,
	`last_key` text DEFAULT '' NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`account_id`, `scene`)
);
--> statement-breakpoint
-- HoYoLAB map marks import (README "Map marks and chests"): HoYoLAB's
-- (map id, point id) to our marker number and scene. Shipped empty, the
-- operator fills it with gi-cdn's `pnpm run markers-import-ids` output.
CREATE TABLE `map_import_ids` (
	`source` text NOT NULL,
	`map` integer NOT NULL,
	`point` integer NOT NULL,
	`n` integer NOT NULL,
	`scene` integer NOT NULL,
	PRIMARY KEY(`source`, `map`, `point`)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `map_marks` (
	`account_id` integer NOT NULL,
	`scene` integer NOT NULL,
	`data` blob NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`account_id`, `scene`)
);
