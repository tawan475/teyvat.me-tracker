-- The shared object list (1.21.20; @gdt/shared map-objects.ts
-- objectContribution, worker/services/map-object-pool.ts): per scene and
-- object (`group:config`), how many accounts whose owner shares (user setting
-- `mapShare`) saw it, never an account id or a state. Written in the same
-- batch as the map_objects row it comes from, as the difference between its
-- old and new part. Objects seen by 3 accounts are map pins for everyone.
CREATE TABLE `map_pool_objects` (
	`scene` integer NOT NULL,
	`object` text NOT NULL,
	`family` integer NOT NULL,
	`gadget` integer DEFAULT 0 NOT NULL,
	`x` integer NOT NULL,
	`y` integer NOT NULL,
	`z` integer NOT NULL,
	`seen` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`scene`, `object`)
) WITHOUT ROWID;
--> statement-breakpoint
-- 1 while the row's part is counted in map_pool_objects above.
ALTER TABLE `map_objects` ADD `pooled` integer DEFAULT 0 NOT NULL;
