import type {
  AccountSettingsPatch,
  ApiLimitsOverride,
  CharacterCurrent,
  CharacterTarget,
  CompactSubstat,
  CustomTarget,
  DeviceAlerts,
  ItemTarget,
  UserSettingsPatch,
  WeaponCurrent,
  WeaponTarget,
} from '@gdt/shared'
import { sql } from 'drizzle-orm'
import {
  customType,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'

/** BLOB column as Uint8Array, whatever shape the driver hands back. */
const bytes = customType<{ data: Uint8Array; driverData: ArrayBuffer | Uint8Array | number[] }>({
  dataType: () => 'blob',
  toDriver: (value) => value,
  fromDriver: (value) =>
    value instanceof Uint8Array
      ? value
      : Array.isArray(value)
        ? Uint8Array.from(value)
        : new Uint8Array(value),
})

/** Epoch milliseconds, filled in by the Worker on insert. */
const timestamp = (name: string) =>
  integer(name)
    .notNull()
    .$defaultFn(() => Date.now())

export const users = sqliteTable(
  'users',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** As typed by the user, for display. */
    username: text('username').notNull(),
    /** Lowercased `username`; what uniqueness and login lookups use. */
    usernameKey: text('username_key').notNull().unique(),
    /**
     * Optional, lowercased; unique when set (SQLite allows many NULLs).
     * `email_verified` is set by a confirmation link (auth_tokens) and
     * cleared when the email changes: never link accounts by an unverified one.
     */
    email: text('email').unique(),
    emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
    /** Argon2id PHC string (see lib/password). Empty: no password set, cannot sign in. */
    passwordHash: text('password_hash').notNull(),
    /**
     * Carried by every refresh token; bumping it (password change, "sign out
     * everywhere") invalidates all of them at once. See lib/session.
     */
    tokenVersion: integer('token_version').notNull().default(0),
    settings: text('settings', { mode: 'json' })
      .$type<UserSettingsPatch>()
      .notNull()
      .$defaultFn(() => ({})),
    createdAt: timestamp('created_at'),
    /**
     * SHA-256 of the user's Irminsul key, which uploads to every account of
     * theirs (routed by the capture's UID). NULL: none. Added in 0007.
     */
    importKeyHash: text('import_key_hash'),
    /**
     * Set (epoch ms) while the user's live hub (worker/services/live.ts) has
     * an open socket; NULL when nobody is listening, so writes skip telling
     * it. Kept by the hub on its first connect and last disconnect. Added in
     * 0010.
     */
    liveSince: integer('live_since'),
    /**
     * Bytes this user may store (services/upload-limits.ts), set by staff for
     * one user; NULL: the site's default. Added in 0018.
     */
    storageQuota: integer('storage_quota'),
    /**
     * The public API's rate-limit tier ('free' | 'supporter', set by staff
     * after a Ko-fi supporter asks on Discord) and staff's per-user override
     * of its numbers (JSON `ApiLimitsOverride`; NULL: the tier's). Added in
     * 0039 (docs/plans/public-api.md §8).
     */
    apiTier: text('api_tier').notNull().default('free'),
    apiLimits: text('api_limits', { mode: 'json' }).$type<ApiLimitsOverride>(),
    /**
     * Where the account was made from (`cf-connecting-ip`, `request.cf`
     * country), so a wave of sign-ups from one address shows. Maintenance
     * clears the IP 90 days after sign-up. Added in 0019.
     */
    signupIp: text('signup_ip'),
    signupCountry: text('signup_country'),
    /** Epoch ms of the last sign-in or refresh, written at most hourly. Added in 0019. */
    lastActiveAt: integer('last_active_at'),
    /**
     * Set (epoch ms) by staff (worker/routes/staff.ts): the user can't sign
     * in, refresh a session or upload with a key (403 `account_suspended`);
     * their data stays. `suspended_reason` is the staff member's note. Added
     * in 0020.
     */
    suspendedAt: integer('suspended_at'),
    suspendedReason: text('suspended_reason'),
    /** Set by staff: uploads (key and website) are refused with 403 `uploads_blocked`. Added in 0020. */
    uploadsBlockedAt: integer('uploads_blocked_at'),
    /** Staff barred the user from map comments (migration 0044). */
    commentsBlockedAt: integer('comments_blocked_at'),
    /**
     * Set (epoch ms) while any of the user's devices has alerts on
     * (`user_sessions.alerts`, docs/plans/capture-link.md); NULL: none, so
     * writes skip telling the hub the facts alerts are worked out from. Kept
     * by the routes that change a device's alerts. Added in 0035.
     */
    alertsOn: integer('alerts_on'),
    /**
     * The browser that signed up held a guest account with data (README
     * "Guest mode"): set by the sign-up's own insert, for the staff Insights
     * page's guest conversions. Added in 0042.
     */
    fromGuest: integer('from_guest', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [
    uniqueIndex('users_import_key_hash_unique')
      .on(t.importKeyHash)
      .where(sql`${t.importKeyHash} is not null`),
    // The staff pages list and count users by when they joined (0020).
    index('users_created_idx').on(t.createdAt),
  ],
)

export const genshinAccounts = sqliteTable(
  'genshin_accounts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name'),
    uid: text('uid'),
    server: text('server', { enum: ['AMERICA', 'EUROPE', 'ASIA', 'SAR'] }),
    /** SHA-256 of the import key; keys are 256-bit random, so no slow hash is needed. */
    importKeyHash: text('import_key_hash').notNull().unique(),
    settings: text('settings', { mode: 'json' })
      .$type<AccountSettingsPatch>()
      .notNull()
      .$defaultFn(() => ({})),
    /**
     * Bumped by every write to this account's snapshots. Cached responses and
     * ETags are keyed on it, so one indexed read revalidates any derived view.
     */
    dataVersion: integer('data_version').notNull().default(0),
    latestSnapshotId: integer('latest_snapshot_id'),
    // Recomputed from the source rows by every write (see recomputeAccount), so
    // dashboards read one row instead of scanning snapshots.
    snapshotCount: integer('snapshot_count').notNull().default(0),
    rawBytes: integer('raw_bytes').notNull().default(0),
    storedBytes: integer('stored_bytes').notNull().default(0),
    createdAt: timestamp('created_at'),
  },
  (t) => [
    index('genshin_accounts_user_idx').on(t.userId),
    // One account per UID per user, so a user key's upload has one place to
    // go. Added in 0007; UIDs are trimmed on every write.
    uniqueIndex('genshin_accounts_user_uid_unique')
      .on(t.userId, t.uid)
      .where(sql`${t.uid} is not null and ${t.uid} <> ''`),
  ],
)

/**
 * Account sharing (0029, docs/plans/account-sharing.md): who besides the
 * owner (`genshin_accounts.user_id`) may see or change an account. A row
 * with `accepted_at` NULL is an invite not yet accepted; it grants nothing.
 * `role`: 'viewer' (reads) or 'editor' (also uploads, planner and marks).
 */
export const accountMembers = sqliteTable(
  'account_members',
  {
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['viewer', 'editor'] }).notNull(),
    /** The owner who invited them; no FK, so the label outlives them. */
    invitedBy: integer('invited_by'),
    createdAt: timestamp('created_at'),
    acceptedAt: integer('accepted_at'),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.userId] }),
    index('account_members_user_idx').on(t.userId, t.acceptedAt),
  ],
)

export const snapshots = sqliteTable(
  'snapshots',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    /** When the inventory was captured (epoch ms). */
    takenAt: integer('taken_at').notNull(),
    /** Latest capture that found this exact inventory; re-uploads only bump it. */
    lastSeenAt: integer('last_seen_at').notNull(),
    createdAt: timestamp('created_at'),
    /** Bytes of the uploaded GOOD file. */
    rawSize: integer('raw_size').notNull(),
    /** Bytes of the sections this snapshot newly stored (shared ones cost nothing). */
    storedSize: integer('stored_size').notNull(),
    deletedAt: integer('deleted_at'),
    // Storage format v2 (@gdt/shared codec/store-v2.ts): the sixteen sections
    // by `section_blobs.id`, NULL for an optional one the capture lacked.
    // The v1 columns (hex hashes, summary JSON, format/version/source) were
    // dropped by migration 0017 once repack had converted every row.
    /** The first 47 bits of the content hash (codec/section-blob.ts contentKey). */
    contentKey: integer('content_key'),
    charactersRef: integer('characters_ref'),
    weaponsRef: integer('weapons_ref'),
    artifactsRef: integer('artifacts_ref'),
    materialsRef: integer('materials_ref'),
    achievementsRef: integer('achievements_ref'),
    playerRef: integer('player_ref'),
    achievementTimesRef: integer('achievement_times_ref'),
    characterExtrasRef: integer('character_extras_ref'),
    /** irminsul's `gi_anecdotes` (added in 0021). */
    anecdotesRef: integer('anecdotes_ref'),
    /** irminsul's `gi_tasks` (added in 0028). */
    tasksRef: integer('tasks_ref'),
    /** Teyvat.me Capture's `gi_collections` (added in 0030). */
    collectionsRef: integer('collections_ref'),
    /** gi_collections' parts from Teyvat.me Capture 1.4.0 on (added in 0031). */
    collections2Ref: integer('collections2_ref'),
    /** Teyvat.me Capture's `gi_wardrobe` (added in 0031). */
    wardrobeRef: integer('wardrobe_ref'),
    /** Teyvat.me Capture's `gi_exploration` (added in 0032). */
    explorationRef: integer('exploration_ref'),
    /** Teyvat.me Capture's `gi_achievement_progress` and `gi_events` (added in 0033). */
    progressRef: integer('progress_ref'),
    /** Teyvat.me Capture 1.8.0+'s top-level keys: gi_teapot, gi_miliastra (added in 0034). */
    extrasRef: integer('extras_ref'),
    /** Summary, GOOD header and per-login player values (codec/snapshot-meta.ts). */
    meta: bytes('meta'),
    /**
     * The build sections Teyvat.me Capture's `gi_off` left out of this
     * capture, as bits (@gdt/shared OFF_SECTION_BITS; 0: all shared), so the
     * account list finds in SQL the newest capture that shared each one
     * (added in 0040, issue 12). The meta keeps the full list.
     */
    offSections: integer('off_sections').notNull().default(0),
  },
  // Every per-account read is of live rows, which this index serves; the
  // trash is only read by maintenance, in whole-table passes (migration 0017
  // dropped the plain (account_id, taken_at) index).
  (t) => [
    uniqueIndex('snapshots_account_taken_live_unique')
      .on(t.accountId, t.takenAt)
      .where(sql`${t.deletedAt} is null`),
    // The staff pages count uploads per day and per window, and each
    // account's trash (a small index: the trash is emptied after 30 days).
    // Added in 0020.
    index('snapshots_created_idx').on(t.createdAt),
    index('snapshots_trash_idx')
      .on(t.accountId)
      .where(sql`${t.deletedAt} is not null`),
  ],
)

/**
 * Snapshot sections in storage format v2 (migration 0016): each stored once
 * per account under the first 8 bytes of its content address, with a stable
 * id that snapshot rows point at. 8 bytes is enough: dedup only ever compares
 * sections of one account, and two different ones sharing 64 bits, among
 * even 100,000 sections in an account, is a ~3·10⁻¹⁰ chance. `kind` is the section kind code (+16 for a
 * delta), `base_id` the blob this one needs to decode (a delta's base, or the
 * blob whose payload is its DEFLATE dictionary), `data` the format byte and
 * payload (@gdt/shared codec/section-blob.ts). Ids are never reused
 * (AUTOINCREMENT), so a stale reference can only miss, never mislead.
 */
export const sectionBlobs = sqliteTable(
  'section_blobs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    hash: bytes('hash').notNull(),
    kind: integer('kind').notNull(),
    baseId: integer('base_id'),
    data: bytes('data').notNull(),
  },
  (t) => [uniqueIndex('section_blobs_account_hash_unique').on(t.accountId, t.hash)],
)

/**
 * The artifact catalog in storage format v2 (migration 0016): identities
 * packed many to a row (@gdt/shared codec/catalog-binary.ts) under the same
 * catalog ids, so snapshots point at them unchanged. An import adds one
 * chunk for its new artifacts; repack merges small ones. Ids still come from
 * `artifacts` (AUTOINCREMENT); a row there only lives until its identity is
 * in a chunk.
 */
export const artifactChunks = sqliteTable(
  'artifact_chunks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    firstId: integer('first_id').notNull(),
    lastId: integer('last_id').notNull(),
    count: integer('count').notNull(),
    data: bytes('data').notNull(),
  },
  (t) => [index('artifact_chunks_account_idx').on(t.accountId)],
)

/**
 * The account's artifact catalog: one immutable row per distinct artifact
 * identity ever seen. Snapshots reference rows by id and carry the mutable
 * state (location, lock, astral mark) themselves.
 */
export const artifacts = sqliteTable(
  'artifacts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    hash: text('hash').notNull(),
    setKey: text('set_key').notNull(),
    slotKey: text('slot_key').notNull(),
    level: integer('level').notNull(),
    rarity: integer('rarity').notNull(),
    mainStatKey: text('main_stat_key').notNull(),
    /** Compact tuples (see CompactSubstat): the catalog is most of an account's storage. */
    substats: text('substats', { mode: 'json' }).$type<CompactSubstat[]>().notNull(),
    unactivatedSubstats: text('unactivated_substats', { mode: 'json' })
      .$type<CompactSubstat[]>()
      .notNull(),
    totalRolls: integer('total_rolls').notNull(),
    elixirCrafted: integer('elixer_crafted', { mode: 'boolean' }).notNull(),
    createdAt: timestamp('created_at'),
  },
  (t) => [uniqueIndex('artifacts_account_hash_unique').on(t.accountId, t.hash)],
)

/**
 * Anecdotes ("Travel Accounts") marked done by hand, by the game's anecdote
 * id (a variant's base). Captured ones come from snapshots (`gi_anecdotes`);
 * these cover what irminsul hasn't seen. Added in 0021.
 */
export const anecdoteMarks = sqliteTable(
  'anecdote_marks',
  {
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    anecdoteId: integer('anecdote_id').notNull(),
    updatedAt: timestamp('updated_at'),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.anecdoteId] })],
)

/**
 * Quests marked done by hand (migration 0036): MainQuest ids, the same ids as
 * the capture's `gi_collections.quests` (captured ones come from snapshots).
 */
export const questMarks = sqliteTable(
  'quest_marks',
  {
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    questId: integer('quest_id').notNull(),
    updatedAt: timestamp('updated_at'),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.questId] })],
)

/**
 * Map markers marked found by hand (migration 0045; docs/plans/interactive-map.md
 * phase 3): ONE row per account and scene, never a row per marker. `data` is
 * the marker numbers' blob of `@gdt/shared` map-marks.ts (format byte, then
 * the sorted numbers as varint gaps), `count` how many it holds. No history
 * (the map has no time travel) and no per-mark times.
 */
export const mapMarks = sqliteTable(
  'map_marks',
  {
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    scene: integer('scene').notNull(),
    data: bytes('data').notNull(),
    count: integer('count').notNull().default(0),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.scene] })],
)

/**
 * HoYoLAB's map points to our marker numbers (migration 0047, WITHOUT
 * ROWID): the translation behind `POST /api/accounts/:id/map-marks/import`.
 * `source` 'h' = HoYoLAB, `map` / `point` its map and point ids, `n` our
 * marker number, `scene` our scene of that marker's map. Shipped empty: the
 * operator fills it from gi-cdn's private id map (`pnpm run
 * markers-import-ids`); without rows the import answers 503.
 */
export const mapImportIds = sqliteTable(
  'map_import_ids',
  {
    source: text('source').notNull(),
    map: integer('map').notNull(),
    point: integer('point').notNull(),
    n: integer('n').notNull(),
    scene: integer('scene').notNull(),
  },
  (t) => [primaryKey({ columns: [t.source, t.map, t.point] })],
)

/**
 * The chests Capture saw on the map (migration 0046; `gi_chests`,
 * `@gdt/shared` chests.ts): ONE row per account and scene, every upload
 * that carries `gi_chests` merged in (latest wins per chest), never a row per
 * chest and never per snapshot. Scene 0 holds chests whose scene is still
 * unknown. `count` / `opened` are the blob's records and how many of them are
 * opened; `last_key` the fingerprint and capture time of the last upload
 * merged into this row (a re-upload of it is skipped unread).
 */
export const mapChests = sqliteTable(
  'map_chests',
  {
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    scene: integer('scene').notNull(),
    data: bytes('data').notNull(),
    count: integer('count').notNull().default(0),
    opened: integer('opened').notNull().default(0),
    lastKey: text('last_key').notNull().default(''),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.scene] })],
)

/**
 * An account's wish history (migration 0023): the clock its pull times are
 * on (hours from UTC, set by the first import) and a version that moves
 * with every change (the history's ETag, and what concurrent imports check
 * before they write). The pulls are in wish_chunks.
 */
export const wishHistories = sqliteTable('wish_histories', {
  accountId: integer('account_id')
    .primaryKey()
    .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
  timezone: integer('timezone').notNull(),
  version: integer('version').notNull().default(0),
  updatedAt: integer('updated_at').notNull(),
})

/**
 * Wish pulls, per account and UIGF banner type (100, 200, 301 incl. 400,
 * 302, 500), in pull order: chunk `seq` 0, 1, … of at most 512 pulls (all
 * but the last full), each `@gdt/shared` encodeWishChunk bytes (format byte
 * + deflate). An import rewrites only the chunks from the first that
 * changed. `newest_id` is the highest game id in the chunk, zero-padded to
 * 20 digits (text order = number order; NULL when it holds only pulls
 * without game ids), for the sync cursor; `newest_time` its newest pull's
 * time, wall-clock seconds on the history's clock, synthetic ids included
 * (migration 0024; NULL on chunks written before it).
 */
export const wishChunks = sqliteTable(
  'wish_chunks',
  {
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    banner: integer('banner').notNull(),
    seq: integer('seq').notNull(),
    count: integer('count').notNull(),
    newestId: text('newest_id'),
    newestTime: integer('newest_time'),
    data: bytes('data').notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.banner, t.seq] })],
)

/**
 * Achievements marked done by hand. Captured completions come from snapshots
 * (`gi_achievements`); these cover what irminsul hasn't seen. Kept out of the
 * account's settings JSON, which rides along on every account request.
 */
export const achievementMarks = sqliteTable(
  'achievement_marks',
  {
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    achievementId: integer('achievement_id').notNull(),
    updatedAt: timestamp('updated_at'),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.achievementId] })],
)

/**
 * Planner goals, one per kind and key: characters, custom characters (`key`
 * their id, the target says what they are) and extra item needs. Current
 * levels come from the latest snapshot; only the targets are stored.
 * `owner` is always '' now: weapon goals moved to `planner_weapon_goals`
 * (migration 0012), which gives each its own id.
 */
export const plannerTargets = sqliteTable(
  'planner_targets',
  {
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['character', 'item', 'custom'] }).notNull(),
    key: text('key').notNull(),
    owner: text('owner').notNull().default(''),
    /** Append-only shape: new fields must be optional. */
    target: text('target', { mode: 'json' })
      .$type<CharacterTarget | CustomTarget | ItemTarget>()
      .notNull(),
    updatedAt: timestamp('updated_at'),
    /**
     * The current state set by hand (a Done, or typed in the goal editor),
     * null for the capture's. It counts only where it is ahead of the
     * capture, so a capture that reaches it retires it. Written by the
     * planner-state route only: goal upserts leave it alone (migration 0011).
     */
    current: text('current', { mode: 'json' }).$type<CharacterCurrent>(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.kind, t.key, t.owner] })],
)

/**
 * Planner weapon goals, each with its own id (made by the app), so two goals
 * can be the same weapon for the same character. `owner` is the character
 * (or custom character id) it is for, '' for a spare. `current` as on
 * planner_targets. Listed in the order they were made (rowid): the first
 * goals of a weapon take the copies the capture has (migration 0012 moved
 * the weapon rows of planner_targets here).
 */
export const plannerWeaponGoals = sqliteTable(
  'planner_weapon_goals',
  {
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    key: text('key').notNull(),
    owner: text('owner').notNull().default(''),
    /** Append-only shape: new fields must be optional. */
    target: text('target', { mode: 'json' }).$type<WeaponTarget>().notNull(),
    updatedAt: timestamp('updated_at'),
    current: text('current', { mode: 'json' }).$type<WeaponCurrent>(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.id] })],
)

/**
 * The history of what the player sets by hand (migration 0038, time travel:
 * docs/plans/time-travel.md §8): every version of every planner goal and
 * every hand mark, with the time it began and ended (`valid_to` NULL while
 * it holds). Written by the routes in routes/progress.ts in the same batch
 * as the change (services/progress-history.ts diffs the live rows against
 * the open versions), so it is transactional; read with `?at=`. Areas:
 * `target` (planner_targets; item = kind \0 key \0 owner), `weapon`
 * (planner_weapon_goals; item = its id), `achievement`, `anecdote`, `quest`
 * (the marks; item = the id, value NULL). Recording began when 0038 ran
 * (site_settings `history.since`, seeded with every row there was).
 */
export const progressHistory = sqliteTable(
  'progress_history',
  {
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    area: text('area', {
      enum: ['target', 'weapon', 'achievement', 'anecdote', 'quest'],
    }).notNull(),
    item: text('item').notNull(),
    /** The row as JSON (goals); NULL for a mark. Append-only shape. */
    value: text('value'),
    validFrom: integer('valid_from').notNull(),
    validTo: integer('valid_to'),
  },
  (t) => [
    index('progress_history_open_idx')
      .on(t.accountId, t.area, t.item)
      .where(sql`${t.validTo} is null`),
    index('progress_history_at_idx').on(t.accountId, t.area, t.validFrom),
  ],
)

/**
 * Planner tasks (migration 0013): built-in ones by their id (daily
 * commissions, the Spiral Abyss…: only the state, `{next?, hidden?}`) and
 * the player's own by an id the app makes (`{task, due, position?}`). The
 * row is written whole; `data` is the task without kind and id (see
 * `plannerTaskInput`), an append-only shape.
 */
export const plannerTasks = sqliteTable(
  'planner_tasks',
  {
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['builtin', 'custom'] }).notNull(),
    id: text('id').notNull(),
    data: text('data', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at'),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.kind, t.id] })],
)

/**
 * Hand edits of material counts on top of the newest capture (Planner):
 * the count is `set_value ?? the capture's`, plus `delta`. `base_seen_at` is
 * the `last_seen_at` of the newest capture when the edit was made (0 for
 * none); once the newest capture is a later one, the edit no longer applies
 * and the next write deletes it (irminsul is the truth).
 */
export const inventoryAdjustments = sqliteTable(
  'inventory_adjustments',
  {
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    delta: integer('delta').notNull().default(0),
    setValue: integer('set_value'),
    baseSeenAt: integer('base_seen_at').notNull(),
    updatedAt: timestamp('updated_at'),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.key] })],
)

/**
 * One-time links (migration 0014): email confirmation (`verify_email`, 24 h)
 * and password reset (`reset_password`, 30 min by mail, 24 h when an admin
 * makes one with scripts/admin-reset-link.mjs). Only the SHA-256 of the token
 * is stored; the link carries the token. `email` is the address it was mailed
 * to (NULL for an admin's link): a confirmation only counts while the user's
 * email is still that address, and the per-hour mail limit counts these rows.
 * Kept a day past expiry (so a late click says "expired"), then purged by
 * maintenance.
 */
export const authTokens = sqliteTable(
  'auth_tokens',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['verify_email', 'reset_password'] }).notNull(),
    tokenHash: text('token_hash').notNull(),
    email: text('email'),
    expiresAt: integer('expires_at').notNull(),
    usedAt: integer('used_at'),
    createdAt: timestamp('created_at'),
  },
  (t) => [
    uniqueIndex('auth_tokens_token_hash_unique').on(t.tokenHash),
    index('auth_tokens_user_kind_idx').on(t.userId, t.kind),
  ],
)

/**
 * Signed-in devices (migration 0019; lib/session): one row per sign-in,
 * named by the `sid` both session JWTs carry. A refresh slides the row
 * (`last_seen_at`, `expires_at`, which equals the refresh JWT's, and where it
 * came from); signing one device out sets `revoked_at`, which refresh and the
 * sensitive routes check. `method`: how it signed in (`legacy`: a refresh
 * token from before rows existed). The IPs are `cf-connecting-ip`, the place
 * `request.cf` (null in dev and tests). Maintenance deletes a row 7 days
 * after it ended. Not `sessions`: migration 0004 dropped a table of that name.
 */
export const userSessions = sqliteTable(
  'user_sessions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    method: text('method', {
      enum: ['password', 'discord', 'google', 'reset', 'legacy', 'irminsul', 'passkey'],
    }).notNull(),
    userAgent: text('user_agent'),
    ip: text('ip'),
    createdIp: text('created_ip'),
    country: text('country'),
    city: text('city'),
    createdAt: timestamp('created_at'),
    lastSeenAt: integer('last_seen_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    revokedAt: integer('revoked_at'),
    // irminsul sessions (method 'irminsul', migration 0022; lib/irminsul-auth,
    // services/irminsul); NULL on browser rows.
    /** The PC's name irminsul sent; `user_agent` is "Irminsul on <device>". */
    deviceName: text('device_name'),
    /** Where its uploads go: by the file's UID, or always `upload_account_id`. */
    uploadMode: text('upload_mode', { enum: ['uid', 'account'] }),
    /**
     * The account in `account` mode. No foreign key (ADD COLUMN with one could
     * make drizzle-kit rebuild the table): reads join it to the user's own
     * accounts, and account ids are never reused (AUTOINCREMENT).
     */
    uploadAccountId: integer('upload_account_id'),
    /** SHA-256 hex of the current refresh token: rotated on every refresh. */
    refreshHash: text('refresh_hash'),
    /** The one before: presenting it again (a stolen copy) ends the session. */
    refreshPrevHash: text('refresh_prev_hash'),
    /**
     * What this device is alerted about (`DeviceAlerts` JSON, Settings →
     * Devices; docs/plans/capture-link.md): a browser by Web Push, Capture by
     * its own notification. NULL: never set. Added in 0035.
     */
    alerts: text('alerts', { mode: 'json' }).$type<DeviceAlerts>(),
    /**
     * The name a client program gave itself when it signed in (`app` of the
     * token request: `teyvatme`, or another client's own name; `@gdt/shared`
     * clientName). NULL: a browser, or a sign-in from before 0041. For the
     * staff Metrics page's Program column. Added in 0041.
     */
    client: text('client'),
    /**
     * What the client's heartbeat last said of itself (`app` and `platform`
     * of `POST /api/irminsul/presence`), written by that route only when one
     * of them changes, so about once per device per update. `client_version_at`:
     * when this version was first heard. For the staff Insights page's
     * Client programs. Added in 0042.
     */
    clientVersion: text('client_version'),
    clientPlatform: text('client_platform'),
    clientVersionAt: integer('client_version_at'),
  },
  (t) => [index('user_sessions_user_revoked_idx').on(t.userId, t.revokedAt)],
)

/**
 * irminsul's one-time authorization codes (migration 0022; services/irminsul):
 * made by `POST /api/oauth/authorize` when the user allows, exchanged once
 * within 60 s by `POST /api/oauth/token` with the PKCE verifier. Only the
 * code's SHA-256 is kept, with what the session it makes needs. `session_id`:
 * the session the exchange made (a second exchange of the code ends it, RFC
 * 6749 §4.1.2). Maintenance deletes rows a day after they expired.
 */
export const oauthCodes = sqliteTable(
  'oauth_codes',
  {
    codeHash: text('code_hash').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    challenge: text('challenge').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    deviceName: text('device_name').notNull(),
    uploadMode: text('upload_mode', { enum: ['uid', 'account'] }).notNull(),
    uploadAccountId: integer('upload_account_id'),
    createdAt: timestamp('created_at'),
    expiresAt: integer('expires_at').notNull(),
    usedAt: integer('used_at'),
    sessionId: integer('session_id'),
  },
  (t) => [index('oauth_codes_expires_idx').on(t.expiresAt)],
)

/**
 * Sign-in identities from OAuth providers (migration 0015): Discord or
 * Google, at most one of each per user, and each provider account linked to
 * at most one user. Linked only by a completed sign-in at the provider, never
 * by matching an email. `email` / `email_verified` are what the provider said
 * at the last sign-in, shown in Settings only: they never confirm the
 * account's own email. `last_used_at`: the last sign-in with it (NULL: never,
 * it was linked from Settings).
 */
export const userIdentities = sqliteTable(
  'user_identities',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider', { enum: ['discord', 'google'] }).notNull(),
    /** Discord's user id (a snowflake) or Google's `sub`. */
    providerUserId: text('provider_user_id').notNull(),
    email: text('email'),
    emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
    displayName: text('display_name'),
    avatarUrl: text('avatar_url'),
    createdAt: timestamp('created_at'),
    lastUsedAt: integer('last_used_at'),
  },
  (t) => [
    uniqueIndex('user_identities_provider_user_unique').on(t.provider, t.providerUserId),
    uniqueIndex('user_identities_user_provider_unique').on(t.userId, t.provider),
  ],
)

/**
 * Passkeys (WebAuthn, migration 0037; lib/webauthn, routes/passkeys): one
 * more way in beside a password, Discord and Google. `credential_id` is the
 * authenticator's id (base64url, unique across users); `public_key` its COSE
 * key (base64url) and `algorithm` the COSE number (-7 ES256, -8 EdDSA, -257
 * RS256); no attestation chain is kept. `sign_count` must climb on every use
 * unless the authenticator keeps none (0). `user_handle` is what the
 * authenticator stores as the user id (an HMAC of the user id, no personal
 * data). `name` is the user's ("Windows Hello"); `last_used_at` NULL until
 * its first sign-in.
 */
export const passkeys = sqliteTable(
  'passkeys',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    credentialId: text('credential_id').notNull(),
    publicKey: text('public_key').notNull(),
    algorithm: integer('algorithm').notNull(),
    signCount: integer('sign_count').notNull().default(0),
    /** JSON array of the transports the browser reported ("internal", "hybrid", …). */
    transports: text('transports', { mode: 'json' }).$type<string[]>(),
    aaguid: text('aaguid'),
    userHandle: text('user_handle').notNull(),
    name: text('name').notNull(),
    createdAt: timestamp('created_at'),
    lastUsedAt: integer('last_used_at'),
  },
  (t) => [
    uniqueIndex('passkeys_credential_id_unique').on(t.credentialId),
    index('passkeys_user_idx').on(t.userId),
  ],
)

/**
 * Personal API tokens for `/api/v1` (migration 0039, docs/plans/public-api.md
 * §3). The token is `gdt_pat_<id>_<secret>`; only SHA-256 of the secret is
 * kept. `scopes`: two bits per area (`@gdt/shared` API_AREAS); `account_ids`:
 * JSON list of the accounts it covers, NULL = all. `last_used_at` is written
 * at most once an hour. Maintenance deletes rows 30 days after they end.
 */
export const apiTokens = sqliteTable(
  'api_tokens',
  {
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    secretHash: text('secret_hash').notNull(),
    scopes: integer('scopes').notNull(),
    accountIds: text('account_ids', { mode: 'json' }).$type<number[]>(),
    createdAt: integer('created_at').notNull(),
    expiresAt: integer('expires_at'),
    lastUsedAt: integer('last_used_at'),
    lastIp: text('last_ip'),
    lastCountry: text('last_country'),
    revokedAt: integer('revoked_at'),
  },
  (t) => [index('api_tokens_user_idx').on(t.userId)],
)

/**
 * Passkey challenges already answered (migration 0037): a challenge is
 * stateless (signed, lib/webauthn), so using one inserts its hash here and a
 * second use finds it. Maintenance deletes rows past `expires_at`.
 */
export const passkeyChallenges = sqliteTable('passkey_challenges', {
  challengeHash: text('challenge_hash').primaryKey(),
  expiresAt: integer('expires_at').notNull(),
})

/**
 * What each user stored per UTC day (migration 0018), for the daily upload
 * quota (services/upload-limits.ts): counted in the import's own write batch,
 * only for an upload that stored a snapshot (a re-upload or a capture seen
 * again stores nothing and counts nothing). `stored_bytes`: its new sections
 * and catalog chunks. Purged by maintenance after UPLOAD_DAYS_KEPT days.
 */
export const userUploadDays = sqliteTable(
  'user_upload_days',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** 'YYYY-MM-DD', UTC. */
    day: text('day').notNull(),
    snapshots: integer('snapshots').notNull().default(0),
    storedBytes: integer('stored_bytes').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] })],
)

/**
 * Site-wide settings staff can change without a deploy (migration 0018):
 * each overrides a default in code, e.g. `upload.daily_snapshots`
 * (services/upload-limits.ts). A missing or unreadable value means the default.
 */
export const siteSettings = sqliteTable('site_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at'),
  /** The staff member who set it; NULL: set by hand (wrangler) or since deleted. */
  updatedBy: integer('updated_by').references(() => users.id, { onDelete: 'set null' }),
})

/**
 * One reading of the whole site per hour (migration 0041; services/metrics.ts
 * `takeSample`, run by the hourly cron): what the staff Metrics page draws
 * its trends from. One row an hour whatever the number of users; `at` is the
 * hour's start (unix ms), so a rerun in the same hour replaces its row.
 */
export const siteSamples = sqliteTable('site_samples', {
  at: integer('at').primaryKey(),
  users: integer('users').notNull().default(0),
  /** Users with an open site socket (`users.live_since`). */
  online: integer('online').notNull().default(0),
  /** Capture sign-ins renewed in the last 20 minutes. */
  capture: integer('capture').notNull().default(0),
  /** Accounts whose live journal got a batch in the last 15 minutes. */
  inGame: integer('in_game').notNull().default(0),
  journals: integer('journals').notNull().default(0),
  /** Live batches so far that UTC day. */
  batches: integer('batches').notNull().default(0),
  dau: integer('dau').notNull().default(0),
  wau: integer('wau').notNull().default(0),
  mau: integer('mau').notNull().default(0),
  /** The two databases' sizes as D1 reported them (0: it did not say). */
  dbBytes: integer('db_bytes').notNull().default(0),
  liveBytes: integer('live_bytes').notNull().default(0),
  // Cloudflare's own figures for the hour before the reading (services/
  // cf-usage.ts `hourFigures`); NULL while the usage token is off or
  // Cloudflare did not answer. Added in 0042.
  cfRequests: integer('cf_requests'),
  cfErrors: integer('cf_errors'),
  cfCpuMs: integer('cf_cpu_ms'),
  cf4xx: integer('cf_4xx'),
  cf429: integer('cf_429'),
  cf5xx: integer('cf_5xx'),
})

/**
 * What each scheduled job did (migration 0042; services/job-runs.ts): one row
 * per run of the hourly reading, the game events sync and the nightly
 * clean-up, about 49 a day in total. `detail` is the job's own result as
 * JSON. Rows older than 60 days go with the nightly run.
 */
export const jobRuns = sqliteTable(
  'job_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    job: text('job').notNull(),
    startedAt: integer('started_at').notNull(),
    tookMs: integer('took_ms').notNull().default(0),
    ok: integer('ok', { mode: 'boolean' }).notNull().default(true),
    detail: text('detail').notNull().default('{}'),
  },
  (t) => [index('job_runs_started_idx').on(t.startedAt)],
)

/**
 * Staff roles (migration 0020), Discord's model: `permissions` is a JSON array
 * of nodes (PERMISSION_NODES in @gdt/shared, or `*` for all), a user's
 * permissions are the union of their roles', and `position` is the
 * hierarchy: higher outranks lower, and staff only act on users and roles
 * below their own highest role. `built_in` marks Owner (`*`, the top), which
 * is given only from the command line (scripts/admin-grant.mjs) and can't be
 * edited from the dashboard. 0020 seeds Owner, Admin, Moderator and Support.
 */
export const roles = sqliteTable('roles', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  /** '#rrggbb'. */
  color: text('color').notNull(),
  position: integer('position').notNull(),
  permissions: text('permissions', { mode: 'json' })
    .$type<string[]>()
    .notNull()
    .$defaultFn(() => []),
  builtIn: integer('built_in', { mode: 'boolean' }).notNull().default(false),
  createdAt: timestamp('created_at'),
})

/**
 * Who holds which role (migration 0020). `assigned_by` is the staff member
 * (NULL: the command line, or since deleted).
 */
export const userRoles = sqliteTable(
  'user_roles',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    roleId: integer('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    assignedBy: integer('assigned_by').references(() => users.id, { onDelete: 'set null' }),
    assignedAt: timestamp('assigned_at'),
  },
  (t) => [primaryKey({ columns: [t.userId, t.roleId] }), index('user_roles_role_idx').on(t.roleId)],
)

/**
 * What staff did (migration 0020): every write from the dashboard and every
 * look at a user's game data (`data.inspect`). No foreign keys: a row
 * outlives the users it names, so the names are kept as labels too.
 * `detail` is a small JSON object (the reason, what changed).
 */
export const adminAudit = sqliteTable(
  'admin_audit',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    actorUserId: integer('actor_user_id').notNull(),
    actorLabel: text('actor_label').notNull(),
    action: text('action').notNull(),
    targetUserId: integer('target_user_id'),
    targetLabel: text('target_label'),
    detail: text('detail', { mode: 'json' })
      .$type<Record<string, unknown>>()
      .notNull()
      .$defaultFn(() => ({})),
    createdAt: timestamp('created_at'),
  },
  (t) => [
    index('admin_audit_created_idx').on(t.createdAt),
    index('admin_audit_target_idx').on(t.targetUserId, t.createdAt),
  ],
)

/**
 * The game's events as the hourly sync read them (migration 0025;
 * worker/services/game-events.ts, docs/plans/game-events.md): the public
 * notice board's Events and Event Wishes per server (`source` 'board',
 * `ann_id` the notice), and the official HoYoLAB posts announcing an
 * Overflowing event (`source` 'hoyolab', `ann_id` the post, `kind` the
 * domain event kind). `start`/`end` are the server's local time
 * (`YYYY-MM-DDTHH:mm`, end exclusive; NULL end: open-ended); `titles` is
 * `{ en, <other site language>? }`. A row stays until a week after it ends, even
 * when the board drops the notice.
 */
export const gameNotices = sqliteTable(
  'game_notices',
  {
    server: text('server', { enum: ['AMERICA', 'EUROPE', 'ASIA', 'SAR'] }).notNull(),
    source: text('source', { enum: ['board', 'hoyolab'] }).notNull(),
    annId: integer('ann_id').notNull(),
    kind: text('kind').notNull(),
    start: text('start').notNull(),
    end: text('end'),
    titles: text('titles', { mode: 'json' })
      .$type<Record<string, string>>()
      .notNull()
      .$defaultFn(() => ({})),
    image: text('image'),
    firstSeenAt: timestamp('first_seen_at'),
    lastSeenAt: timestamp('last_seen_at'),
  },
  (t) => [primaryKey({ columns: [t.server, t.source, t.annId] })],
)

/**
 * A browser's Web Push subscription (migration 0035; worker/lib/web-push.ts,
 * docs/plans/capture-link.md): one row per endpoint, tied to the session that
 * made it, so signing that device out ends its alerts. `failures` counts sends
 * in a row the push service refused for a reason other than gone (404/410
 * delete the row at once).
 */
export const pushSubscriptions = sqliteTable(
  'push_subscriptions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sessionId: integer('session_id')
      .notNull()
      .references(() => userSessions.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull(),
    /** The browser's keys (base64url): P-256 public key and auth secret. */
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    createdAt: timestamp('created_at'),
    lastOkAt: integer('last_ok_at'),
    failures: integer('failures').notNull().default(0),
  },
  (t) => [
    uniqueIndex('push_subscriptions_endpoint_unique').on(t.endpoint),
    index('push_subscriptions_user_idx').on(t.userId),
    index('push_subscriptions_session_idx').on(t.sessionId),
  ],
)

/**
 * Unused since 2026-10-31: today's farm plan the Planner published for
 * Capture's Today screen (migration 0035), a feature the user dropped the
 * same day. Kept because migrations never drop tables (migrations.test.ts).
 */
export const accountToday = sqliteTable('account_today', {
  accountId: integer('account_id')
    .primaryKey()
    .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
  at: integer('at').notNull(),
  data: text('data').notNull(),
})

/**
 * The last big part of each kind an account uploaded (today: its artifact
 * list), by fingerprint, and the stored section made from it: an upload with
 * the same list points at that section again without reading the list
 * (docs/plans/lighter-upload.md, step 1; services/import). One row per
 * account and part. `blob_id` is checked against `section_blobs` whenever it
 * is read (no foreign key: the daily collection may take the blob, and the
 * next upload then reads its list in full). Added in 0043.
 */
export const partMarks = sqliteTable(
  'part_marks',
  {
    accountId: integer('account_id')
      .notNull()
      .references(() => genshinAccounts.id, { onDelete: 'cascade' }),
    /** 'artifacts'. */
    part: text('part').notNull(),
    /** 16 bytes: `artifactsFingerprint` of the list. */
    fingerprint: bytes('fingerprint').notNull(),
    /** 16 bytes: the full section's content hash (what the snapshot's content hash is built from). */
    sectionHash: bytes('section_hash').notNull(),
    /** The `section_blobs` row a snapshot made from this list points at. */
    blobId: integer('blob_id').notNull(),
    /** JSON: what the import needs from the list besides its section (the summary's figures). */
    info: text('info').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.part] })],
)

/**
 * Comments on map points (migration 0044, docs/plans/interactive-map.md): one
 * per user per point, plain text. `point_id` is the game data's point id (no
 * table of points here). `hidden_at` is set by reports and cleared by staff,
 * who then set `cleared_at`: reports no longer hide a comment staff kept.
 * Deleting is a real delete; votes and reports go with it.
 */
export const mapComments = sqliteTable(
  'map_comments',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    pointId: integer('point_id').notNull(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    createdAt: integer('created_at').notNull(),
    editedAt: integer('edited_at'),
    hiddenAt: integer('hidden_at'),
    clearedAt: integer('cleared_at'),
  },
  (t) => [
    uniqueIndex('map_comments_point_user_idx').on(t.pointId, t.userId),
    index('map_comments_user_idx').on(t.userId, t.createdAt),
  ],
)

/** One vote per user per comment: `value` 1 or -1 (no row = no vote). */
export const mapCommentVotes = sqliteTable(
  'map_comment_votes',
  {
    commentId: integer('comment_id')
      .notNull()
      .references(() => mapComments.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    value: integer('value').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.commentId, t.userId] }),
    index('map_comment_votes_user_idx').on(t.userId),
  ],
)

/** One report per user per comment. */
export const mapCommentReports = sqliteTable(
  'map_comment_reports',
  {
    commentId: integer('comment_id')
      .notNull()
      .references(() => mapComments.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.commentId, t.userId] }),
    index('map_comment_reports_user_idx').on(t.userId),
  ],
)
