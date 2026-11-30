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
