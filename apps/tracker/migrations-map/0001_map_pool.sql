-- The shared chest figures ("From players" on the map's chest card;
-- @gdt/shared map-pool.ts, worker/services/map-pool.ts): totals per scene and
-- chest over every account whose owner shares (user setting `mapShare`), never
-- an account id. Written in the same batch as the map_chests row they come
-- from, as the difference between its old and new part.
CREATE TABLE `map_pool_chests` (
	`scene` integer NOT NULL,
	`chest` text NOT NULL,
	`x` integer,
	`y` integer,
	`z` integer,
	`gadget` integer,
	`seen` integer DEFAULT 0 NOT NULL,
	`opened` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`scene`, `chest`)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `map_pool_items` (
	`scene` integer NOT NULL,
	`chest` text NOT NULL,
	`item` integer NOT NULL,
	`n` integer DEFAULT 0 NOT NULL,
	`total` integer DEFAULT 0 NOT NULL,
	`lo` integer NOT NULL,
	`hi` integer NOT NULL,
	PRIMARY KEY(`scene`, `chest`, `item`)
) WITHOUT ROWID;
--> statement-breakpoint
-- 1 while the row's part is counted in the pool tables above.
ALTER TABLE `map_chests` ADD `pooled` integer DEFAULT 0 NOT NULL;
