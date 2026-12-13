-- Reports on map points (1.21.24; @gdt/shared map-reports.ts,
-- worker/routes/map-reports.ts): a signed-in player says a pin is wrong and
-- staff (map.comments) check it later. No foreign keys into gdt: user and
-- account deletes clear these rows by hand, the nightly sweep the rest.
CREATE TABLE `map_reports` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`user_id` integer NOT NULL,
	`account_id` integer,
	`scene` integer NOT NULL,
	`point_id` integer NOT NULL,
	`source` text NOT NULL,
	`kind` text NOT NULL,
	`x` integer NOT NULL,
	`z` integer NOT NULL,
	`floor` integer,
	`reason` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`context` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`done_by` integer,
	`done_at` integer
);
--> statement-breakpoint
CREATE INDEX `map_reports_status_idx` ON `map_reports` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `map_reports_user_point_idx` ON `map_reports` (`user_id`,`scene`,`point_id`);--> statement-breakpoint
CREATE INDEX `map_reports_account_idx` ON `map_reports` (`account_id`);