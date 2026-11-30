# Databases: what goes where, and what to do when one nears 10 GB (2026-12-01)

The user's decision (2026-12-01): split data by purpose across D1 databases,
and write down what to do before one of them reaches D1's 10 GB cap. This is
that note. It is short on purpose: the steps are what matters.

## 1. Which database holds what

| Database | Binding | Holds | Grows with |
|---|---|---|---|
| `gdt` | `DB` | users, sign-ins, accounts, **snapshots and their section blobs** (the bulk), the artifact catalog, wish history, planner, hand marks, staff and audit, **user content** (map comments, votes, reports) | captures × accounts |
| `gdt-live` | `LIVE_DB` | live sync: one journal row per account, spilled batches, chart points per account and day | accounts sending live changes |
| `gdt-map` | `MAP_DB` | the map: found marks (`map_marks`) and Capture's chests (`map_chests`), one row per account and map; the HoYoLAB import ids (`map_import_ids`, static) | accounts that use the map |

`gdt-map` was split out before its tables ever shipped (they were `gdt`
migrations 0045-0047 in development only), so no data had to move.

## 2. Why they are split

- **One query at a time per database.** D1 runs a database's queries one
  after another; a busy purpose (live batches, map writes) no longer queues
  behind uploads, and the other way round.
- **10 GB each.** The cap is per database: three databases are three caps.
- **Restore one without the others.** Time Travel works per database: a bad
  map migration can be rolled back without rolling back snapshots.
- **Billing does not change.** D1 bills rows and storage summed over the
  account, not per database.

## 3. The rule for new tables

- **A table goes where its purpose is.** New map state goes to `gdt-map`,
  live-sync state to `gdt-live`; everything else to `gdt` until §4 says
  otherwise.
- **Never a join across databases.** Reads that need two databases are two
  statements, side by side where they can be (`Promise.all`), never a
  loop of lookups.
- **Cross-database deletes by hand.** A table outside `gdt` has no foreign
  key into it: add its rows to every delete path (account delete, self
  delete, staff user and account delete; see `services/map-db.ts`
  `deleteMapData`, `services/live-sync.ts` `deleteLiveData`), and give the
  nightly maintenance a bounded sweep for what a failed delete leaves
  (`sweepMapOrphans`).
- **A missing binding turns the feature off, nothing else** (503 on its own
  routes, skipped side work), so an old self-host config keeps running.
- **Keep new user-content and map code in the schema layer** (the schema
  files and the service modules), and avoid SQLite-only features where a
  plain form costs nothing (plain SQL types; `json_each`, `WITHOUT ROWID`
  and the like only where measured to matter, as the import table's
  lookup). That keeps the option of §5 open.

## 4. When a database nears 10 GB

**Triggers, per database: 6 GB = plan (pick the step below and schedule it),
8 GB = act (do it now).**

Where to read the size:

- `gdt` and `gdt-live`: staff **Metrics → Capacity** (`databases`, from D1's
  `meta.size_after`) and its hourly trend (`site_samples.db_bytes` /
  `live_bytes`, one row an hour).
- `gdt-map`: **not on the page yet.** The hourly sample has one column per
  database, not a per-database list, so adding it needs: a `map_bytes`
  column on `site_samples` (one `ADD COLUMN` migration on `gdt`), one cheap
  read on `MAP_DB` in `nowPass` (`services/metrics.ts`) for its
  `size_after`, and a third entry in the Capacity `databases` list (and the
  `'gdt' | 'gdt-live'` name type in `@gdt/shared` metrics.ts). Until then:
  `pnpm exec wrangler d1 info gdt-map` (monthly is plenty: it grows slowly).

### gdt (snapshots are the bulk)

In this order; each step buys time before the next is needed.

1. **Old snapshots' section blobs to monthly R2 packs.** Already planned:
   `docs/plans/storage-efficiency.md` Phase 3 ("Frozen range packs + tail":
   a finished month's pack mirrored to R2, 1 operation and 0 D1 rows to
   serve). Once packs exist, a month older than N months can drop its
   `section_blobs` rows from D1 and keep only the pack in R2; the snapshot
   rows (small) stay.
2. **Compact history.** The owner's tool exists (`POST
   /api/accounts/:id/snapshots/compact`, `@gdt/shared` `compactPlan`: one
   snapshot per day or week before an age). At this point: a site default
   (for example: one a day after 90 days, one a week after a year), applied by
   an off-Cloudflare command like `admin:repack`, announced to users first.
3. **Snapshots into their own database.** `snapshots`, `section_blobs` and
   `artifact_chunks` move to `gdt-snapshots`. The upload's single atomic
   store batch (`services/import.ts`, label `store`: blobs, the snapshot
   row, the counter triggers, `user_upload_days`) becomes two: first the
   snapshot database (blobs + row, guarded by the content key as today),
   then `gdt` (account counters, the upload day, the data version). A
   failure between them leaves counters behind, so the account counters
   move from triggers to a recompute (`recomputeAccount`) the second batch
   runs and maintenance repeats. Deletes and the trash purge follow the
   cross-database rule of §3. One more round trip per upload.
4. **Shard snapshot storage by account id.** Several snapshot databases
   (a binding list `SNAPSHOT_DBS`), a column `genshin_accounts.shard`
   (0 = the first) decides which one an account reads and writes; new
   accounts go to the emptiest shard (by the hourly size reading). An account
   never moves while live: only by an offline copy (copy its rows, verify
   they decode, flip `shard`, delete the old rows), like `admin:repack`.

### gdt-live

Bounded by design: journals collapse into a snapshot (3 h + 500 paths, or
1 MB), batches spill only past 16 KB, chart points fold to one row per
account per day. If it still grows: **raise the fold** (points per week
after a month instead of per day), **shorten retention** (drop `live_points`
older than a year: the snapshots keep the history), and lower `COLLAPSE_BYTES`.

### gdt-map

Marks and chests are one row per account and map, capped per account (64
chest rows, 1 MB a map; 200,000 marks a map), so the size is bounded by
accounts × maps. At the cap: **shard by account id like snapshots** (a
binding list and `genshin_accounts.map_shard`). The import table is static
(one row per HoYoLAB point, filled by the operator) and does not grow with
users.

### User content (comments today, in gdt)

Move it to its own database (`gdt-content`) **when it passes 1 GB, or
before pins and routes ship** (the next kinds of user content), whichever
comes first: copy the tables with their ids kept, a read-only window of a
few minutes (writes answer 503 while the copy runs), switch the binding,
delete the old tables. Then **archive old threads**: threads with no
activity for a year move to R2 as one JSON file per map point, read back on
demand.

### What not to do

- **One database per user.** Cloudflare allows 50,000 databases, but every
  query then needs routing, nothing can be listed or counted across users
  (staff, insights, maintenance), and migrations run 50,000 times.
- **Cross-database joins in the Worker on hot paths** (fetch from one,
  loop over the other). Hot reads stay inside one database; only small,
  bounded reads cross (as the map's listener read does).

## 5. Leaving D1? (the user's question, 2026-12-01)

**Answer: stay on D1, with databases split by purpose.** Reasons and numbers
are in `docs/plans/postgres-analysis.md` (compute is not the bottleneck,
speed gets worse for visitors far from one Postgres region, and the bill
gains a fixed floor).

- **Postgres only for user content**, and only if it becomes feed-, ranking-
  or search-heavy (ordering by votes across all points, full-text search
  over comments): what SQLite does poorly at scale. Snapshots, live sync and
  the map stay on D1.
- **Moving the backend to a server is possible** with the existing
  self-host stack (`self-host/`: the same Worker on workerd, its databases as
  local SQLite files). Before any decision it is **rehearsed on a test
  server**: a copy of production data, the smoke test, a week of measured
  latency and cost.
- **Triggers to revisit:** the Cloudflare bill passing an amount the user
  sets, or a CPU limit blocking a feature.
- Meanwhile, the rule in §3 keeps the door open: user-content and map code
  stays in the schema layer and avoids SQLite-only features where that costs
  nothing.

## 6. Round trips the split costs (map routes, 2026-12-01)

The map's writes used to put their data version bump or listener read in
the same `gdt` batch. They now cross databases (calls / round trips' time,
counted by `worker/test/map-db.test.ts`):

| Route | Before (one database) | After |
|---|---|---|
| `PATCH …/map-marks` | read, write+listener: 2 / 2 | read (map), write (map) ∥ listener (gdt): 3 / 2 |
| `POST …/map-marks/import` | lookup, scene read, writes+listener: 3 / 3 | lookup, scene read, writes (map) ∥ listener (gdt): 4 / 3 |
| `PATCH …/map-chests` | read, write+listener: 2 / 2 | read (map), write (map) ∥ listener (gdt): 3 / 2 |
| chest merge after an upload (`waitUntil`) | read, writes+bump+listener: 2 / 2 | read (map), writes (map), then bump+listener (gdt): 3 / 3, after the answer |
| remove part `chests` | delete+bump+listener: 1 / 1 | delete (map) ∥ bump+listener (gdt): 2 / 1 |
| `GET …/map-marks`, `GET …/map-chests` | 1 / 1 | 1 / 1 (on gdt-map) |
