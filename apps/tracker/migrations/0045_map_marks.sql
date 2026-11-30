CREATE TABLE `map_marks` (
	`account_id` integer NOT NULL,
	`scene` integer NOT NULL,
	`data` blob NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`account_id`, `scene`),
	FOREIGN KEY (`account_id`) REFERENCES `genshin_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
