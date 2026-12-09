-- The chest types' figures (GET /api/map/pool/types; @gdt/shared map-pool.ts,
-- worker/services/map-pool.ts): per scene, gadget and look, the pooled Capture
-- openings and what they gave per item and amount bucket, totals only, never an
-- account id. Written in the same batch as the map_chests row they come from,
-- as the difference between its old and new part, like map_pool_chests.
CREATE TABLE `map_pool_amounts` (
	`scene` integer NOT NULL,
	`gadget` integer NOT NULL,
	`look` integer NOT NULL,
	`item` integer NOT NULL,
	`bucket` integer NOT NULL,
	`n` integer DEFAULT 0 NOT NULL,
	`total` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`scene`, `gadget`, `look`, `item`, `bucket`)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `map_pool_types` (
	`scene` integer NOT NULL,
	`gadget` integer NOT NULL,
	`look` integer NOT NULL,
	`openings` integer DEFAULT 0 NOT NULL,
	`players` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`scene`, `gadget`, `look`)
) WITHOUT ROWID;
