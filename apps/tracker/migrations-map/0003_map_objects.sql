-- Capture's world objects (gi_objects, @gdt/shared map-objects.ts;
-- worker/services/map-objects.ts): one row per account and scene, the objects
-- as one blob, merged after each upload or live send. No foreign keys: account
-- deletes clear it by hand (services/map-db.ts), the nightly sweep the rest.
CREATE TABLE `map_objects` (
	`account_id` integer NOT NULL,
	`scene` integer NOT NULL,
	`data` blob NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	`last_key` text DEFAULT '' NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`account_id`, `scene`)
);
