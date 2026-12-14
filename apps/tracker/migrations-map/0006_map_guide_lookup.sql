-- A point card's HoYoLAB guide (1.21.26, worker/routes/map-guide.ts) looks a
-- marker number up the other way: (source, scene, n) to HoYoLAB's point.
CREATE INDEX `map_import_ids_n_idx` ON `map_import_ids` (`source`,`scene`,`n`);