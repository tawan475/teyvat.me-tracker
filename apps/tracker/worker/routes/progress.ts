/**
 * Per-account progress the player sets by hand: achievements and anecdotes
 * marked done, planner goals, the planner's hand edits on top of the newest capture
 * (material counts, a goal's current state) and its tasks (built-in dailies
 * and weeklies, the player's own). None of it touches snapshots,
 * so `dataVersion` (and with it every cached bundle) stays put.
 *
 * Writes go through `json_each` so a bulk change (a Seelie import is a few
 * hundred rows) is one statement, and each request is a single D1 batch:
 * the writes followed by the read that answers it. Planner writes and
 * anecdote marks tell the user's other tabs and devices (`planner` live
 * event).
 *
 * Planner goals live in two tables: `planner_targets` (characters, custom
 * characters, item needs: one per kind and key) and `planner_weapon_goals`
 * (each weapon goal by its own id, so a weapon can have several). Apps from
 * before migration 0012 name weapon goals by weapon and owner; those writes
 * still land (on the first such goal, or on all of them for a removal).
 */

import {
  achievementMarksPatch,
  anecdoteMarksPatch,
  mapChestsPatch,
  mapObjectsPatch,
  mapMarksImport,
  mapMarksPatch,
  plannerStatePatch,
  plannerTargetsPatch,
  plannerTasksPatch,
  questMarksPatch,
  type AchievementMarksResponse,
  type AnecdoteMarksResponse,
  type CurrentOverride,
  type MapChestsPatchResponse,
  type MapChestsResponse,
  type MapObjectsPatchResponse,
  type MapObjectsResponse,
  type MapMarksImportResponse,
  type MapMarksPatchResponse,
  type MapMarksResponse,
  type InventoryAdjustment,
  type PlannerStateResponse,
  type PlannerTarget,
  type PlannerTargetsResponse,
  type PlannerTask,
  type PlannerTasksResponse,
  type QuestMarksResponse,
} from '@gdt/shared'
import { Hono } from 'hono'
import { getDb } from '../db/client'
import type { AppEnv } from '../env'
import { accountEtag, bodyEtag, checkEtag } from '../lib/etag'
import { D1Meter } from '../lib/meter'
import { ApiError, idParam, parseJson, rateLimit } from '../lib/http'
import { requireUser } from '../lib/session'
import { assertAccount, loadAccount } from '../services/accounts'
import { changeMapChest, chestsUpdatedAt, readMapChests } from '../services/map-chests'
import { onMapDb, requireMapDb } from '../services/map-db'
import { changeMapMarks, readMapMarks } from '../services/map-marks'
import { clearMapObjects, objectsUpdatedAt, readMapObjects } from '../services/map-objects'
import { importMapMarks } from '../services/map-marks-import'
import {
  AT_SQL,
  SINCE_SQL,
  goalsAt,
  historyStatements,
  marksAt,
  type HistoryArea,
  type HistoryRow,
} from '../services/progress-history'
import {
  listenerOf,
  listenerStatement,
  notifyAccount,
  notifyUser,
  senderTab,
} from '../services/live'

/** Bytes a HoYoLAB marks import may send (20,000 pairs are about 400 KB). */
const MAP_IMPORT_BODY_LIMIT = 512 * 1024

const SELECT_MARKS =
  'SELECT achievement_id AS id FROM achievement_marks WHERE account_id = ?1 ORDER BY achievement_id'

const SELECT_ANECDOTE_MARKS =
  'SELECT anecdote_id AS id FROM anecdote_marks WHERE account_id = ?1 ORDER BY anecdote_id'

const SELECT_QUEST_MARKS =
  'SELECT quest_id AS id FROM quest_marks WHERE account_id = ?1 ORDER BY quest_id'

/** Goals by kind and key; weapon goals in the order they were made (rowid). */
const SELECT_TARGETS = `SELECT kind, NULL AS id, key, owner, target, updated_at AS updatedAt, 0 AS n
  FROM planner_targets WHERE account_id = ?1
  UNION ALL
  SELECT 'weapon', id, key, owner, target, updated_at, rowid
  FROM planner_weapon_goals WHERE account_id = ?1
  ORDER BY kind, n, key, owner`

interface TargetRow {
  kind: PlannerTarget['kind']
  id: string | null
  key: string
  owner: string
  target: string
  updatedAt: number
  n: number
}

function toTargets(rows: TargetRow[]): PlannerTarget[] {
  return rows.map(({ n: _, id, ...row }) => {
    const target = JSON.parse(row.target)
    return (id === null ? { ...row, target } : { ...row, id, target }) as PlannerTarget
  })
}

/**
 * Weapon goal rows `?2` (a JSON array) name: by `id`, or (no id) every goal
 * with that `key` and `owner`. For a statement on planner_weapon_goals.
 */
const WEAPON_MATCH = `EXISTS (SELECT 1 FROM json_each(?2) r WHERE
  CASE WHEN json_extract(r.value, '$.id') IS NOT NULL
    THEN json_extract(r.value, '$.id') = planner_weapon_goals.id
    ELSE json_extract(r.value, '$.key') = planner_weapon_goals.key
      AND json_extract(r.value, '$.owner') = planner_weapon_goals.owner END)`

/**
 * The newest capture's `last_seen_at` (0 without one), for account `?1`: the
 * capture hand edits are made against. Seen-again uploads move it too: the
 * game showed the same bag later, so edits made in between are replaced.
 */
const CAPTURED = `(SELECT COALESCE(MAX(s.last_seen_at), 0) FROM genshin_accounts AS a
  JOIN snapshots AS s ON s.id = a.latest_snapshot_id WHERE a.id = ?1)`

const SELECT_ADJUSTMENTS = `SELECT key, delta, set_value AS "set", base_seen_at AS base,
  updated_at AS updatedAt FROM inventory_adjustments WHERE account_id = ?1 ORDER BY key`

const SELECT_OVERRIDES = `SELECT kind, NULL AS id, key, owner, current FROM planner_targets
  WHERE account_id = ?1 AND current IS NOT NULL
  UNION ALL
  SELECT 'weapon', id, key, owner, current FROM planner_weapon_goals
  WHERE account_id = ?1 AND current IS NOT NULL
  ORDER BY kind, key, owner, id`

interface OverrideRow {
  kind: CurrentOverride['kind']
  id: string | null
  key: string
  owner: string
  current: string
}

function plannerState(
  captured: D1Result | undefined,
  adjustments: D1Result | undefined,
  overrides: D1Result | undefined,
): PlannerStateResponse {
  const at = (captured?.results[0] as { captured?: number } | undefined)?.captured ?? 0
  return {
    capturedAt: at > 0 ? at : null,
    adjustments: (adjustments?.results ?? []) as unknown as InventoryAdjustment[],
    overrides: ((overrides?.results ?? []) as unknown as OverrideRow[]).map(({ id, ...row }) => {
      const current = JSON.parse(row.current)
      return (id === null ? { ...row, current } : { ...row, id, current }) as CurrentOverride
    }),
  }
}

/** Built-in tasks first, then custom ones by position, then as made. */
const SELECT_TASKS = `SELECT kind, id, data, updated_at AS updatedAt FROM planner_tasks
  WHERE account_id = ?1
  ORDER BY kind, COALESCE(json_extract(data, '$.position'), 1000000), rowid`

interface TaskRow {
  kind: PlannerTask['kind']
  id: string
  data: string
  updatedAt: number
}

function toTasks(rows: TaskRow[]): PlannerTask[] {
  return rows.map(({ kind, id, data, updatedAt }) => ({
    ...(JSON.parse(data) as object),
    kind,
    id,
    updatedAt,
  })) as PlannerTask[]
}

/*
 * The reads of each GET below, shared with staff Inspect (routes/staff.ts),
 * which checks its own access first.
 */

export async function readAchievementMarks(
  d1: D1Database,
  id: number,
): Promise<AchievementMarksResponse> {
  const { results } = await d1.prepare(SELECT_MARKS).bind(id).all<{ id: number }>()
  return { done: results.map((r) => r.id) }
}

export async function readAnecdoteMarks(
  d1: D1Database,
  id: number,
): Promise<AnecdoteMarksResponse> {
  const { results } = await d1.prepare(SELECT_ANECDOTE_MARKS).bind(id).all<{ id: number }>()
  return { done: results.map((r) => r.id) }
}

export async function readPlannerTargets(
  d1: D1Database,
  id: number,
): Promise<PlannerTargetsResponse> {
  const { results } = await d1.prepare(SELECT_TARGETS).bind(id).all<TargetRow>()
  return { targets: toTargets(results) }
}

export async function readPlannerState(d1: D1Database, id: number): Promise<PlannerStateResponse> {
  const [captured, adjustments, overrides] = await d1.batch([
    d1.prepare(`SELECT ${CAPTURED} AS captured`).bind(id),
    d1.prepare(SELECT_ADJUSTMENTS).bind(id),
    d1.prepare(SELECT_OVERRIDES).bind(id),
  ])
  return plannerState(captured, adjustments, overrides)
}

export async function readPlannerTasks(d1: D1Database, id: number): Promise<PlannerTasksResponse> {
  const { results } = await d1.prepare(SELECT_TASKS).bind(id).all<TaskRow>()
  return { tasks: toTasks(results) }
}

/**
 * Time travel's `?at=<ms>`: the hand-set state as it was then
 * (services/progress-history.ts), or null for now.
 */
function atParam(c: { req: { query(name: string): string | undefined } }): number | null {
  const raw = c.req.query('at')
  if (raw === undefined) return null
  if (!/^\d{1,15}$/.test(raw)) throw new ApiError(400, 'bad_at', 'at must be a time in ms')
  return Number(raw)
}

/**
 * What held at `at`: the versions of `areas` once recording had begun; before
 * it (`recorded` false) nothing is known, and marks fall back to those whose
 * last change was by then (`fallback`, a SELECT of ids for `?1`, `?2` = at).
 */
async function readAt(
  d1: D1Database,
  id: number,
  at: number,
  areas: readonly HistoryArea[],
  fallback?: string,
): Promise<{ rows: HistoryRow[]; since: number | null; recorded: boolean; earlier: number[] }> {
  const [since, rows, earlier] = await d1.batch([
    d1.prepare(SINCE_SQL),
    d1.prepare(AT_SQL).bind(id, JSON.stringify(areas), at),
    ...(fallback ? [d1.prepare(fallback).bind(id, at)] : []),
  ])
  const start = (since?.results[0] as { since?: number } | undefined)?.since ?? null
  const recorded = start !== null && at >= start
  return {
    rows: recorded ? ((rows?.results ?? []) as unknown as HistoryRow[]) : [],
    since: start,
    recorded,
    earlier: recorded ? [] : ((earlier?.results ?? []) as { id: number }[]).map((r) => r.id),
  }
}

/** Hand marks of `area` at `at` (see readAt). */
async function marksAtTime(
  d1: D1Database,
  id: number,
  at: number,
  area: HistoryArea,
  table: string,
  column: string,
): Promise<AchievementMarksResponse> {
  const past = await readAt(
    d1,
    id,
    at,
    [area],
    `SELECT ${column} AS id FROM ${table} WHERE account_id = ?1 AND updated_at <= ?2 ORDER BY ${column}`,
  )
  return {
    done: past.recorded ? marksAt(past.rows, area) : past.earlier,
    history: { since: past.since, recorded: past.recorded },
  }
}

/**
 * Rows an account may have of each kind. Keys are the client's, so only a
 * cap bounds them; the fullest real account (2026-12-19) had 133 goals, 102
 * weapon goals, 37 tasks and 1,910 marks. One request may pass a cap by its
 * own rows; after that new ones are not stored, which the answer shows.
 */
export const MAX_ROWS = {
  planner_targets: 2_000,
  planner_weapon_goals: 2_000,
  planner_tasks: 1_000,
  inventory_adjustments: 5_000,
  achievement_marks: 10_000,
  anecdote_marks: 5_000,
  quest_marks: 10_000,
} as const

/** SQL: account `?1` has room for another row of `table`. */
const room = (table: keyof typeof MAX_ROWS) =>
  `(SELECT count(*) FROM ${table} WHERE account_id = ?1) < ${MAX_ROWS[table]}`

export const progress = new Hono<AppEnv>()
  .use(requireUser)
  // Far above a player's clicks, far below a script's.
  .use(async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      await rateLimit(c.env.WRITE_LIMITER, `progress:${c.get('userId')}`)
    }
    await next()
  })

  .get('/:id/achievement-marks', async (c) => {
    const id = idParam(c, 'id')
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'view')
    const at = atParam(c)
    if (at !== null) {
      return c.json<AchievementMarksResponse>(
        await marksAtTime(c.env.DB, id, at, 'achievement', 'achievement_marks', 'achievement_id'),
      )
    }
    return c.json<AchievementMarksResponse>(await readAchievementMarks(c.env.DB, id))
  })

  /** `done` is applied before `undone`, so an id in both ends up unmarked. */
  .patch('/:id/achievement-marks', async (c) => {
    const id = idParam(c, 'id')
    const body = await parseJson(c, achievementMarksPatch)
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'edit')
    const d1 = c.env.DB
    const now = Date.now()
    const statements: D1PreparedStatement[] = []
    if (body.done.length > 0) {
      statements.push(
        // (A WHERE is needed: it resolves SQLite's INSERT … SELECT … ON CONFLICT parse ambiguity.)
        d1
          .prepare(
            `INSERT INTO achievement_marks (account_id, achievement_id, updated_at)
             SELECT ?1, value, ?2 FROM json_each(?3) WHERE ${room('achievement_marks')}
             ON CONFLICT (account_id, achievement_id) DO UPDATE SET updated_at = excluded.updated_at`,
          )
          .bind(id, now, JSON.stringify(body.done)),
      )
    }
    if (body.undone.length > 0) {
      statements.push(
        d1
          .prepare(
            `DELETE FROM achievement_marks
             WHERE account_id = ?1 AND achievement_id IN (SELECT value FROM json_each(?2))`,
          )
          .bind(id, JSON.stringify(body.undone)),
      )
    }
    const results = await d1.batch([
      ...statements,
      ...historyStatements(d1, id, now, ['achievement']),
      d1.prepare(SELECT_MARKS).bind(id),
    ])
    const rows = (results.at(-1)!.results ?? []) as { id: number }[]
    return c.json<AchievementMarksResponse>({ done: rows.map((r) => r.id) })
  })

  .get('/:id/anecdote-marks', async (c) => {
    const id = idParam(c, 'id')
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'view')
    const at = atParam(c)
    if (at !== null) {
      return c.json<AnecdoteMarksResponse>(
        await marksAtTime(c.env.DB, id, at, 'anecdote', 'anecdote_marks', 'anecdote_id'),
      )
    }
    return c.json<AnecdoteMarksResponse>(await readAnecdoteMarks(c.env.DB, id))
  })

  /** `done` is applied before `undone`, so an id in both ends up unmarked. */
  .patch('/:id/anecdote-marks', async (c) => {
    const id = idParam(c, 'id')
    const body = await parseJson(c, anecdoteMarksPatch)
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'edit')
    const d1 = c.env.DB
    const now = Date.now()
    const statements: D1PreparedStatement[] = []
    if (body.done.length > 0) {
      statements.push(
        // (A WHERE is needed: it resolves SQLite's INSERT … SELECT … ON CONFLICT parse ambiguity.)
        d1
          .prepare(
            `INSERT INTO anecdote_marks (account_id, anecdote_id, updated_at)
             SELECT ?1, value, ?2 FROM json_each(?3) WHERE ${room('anecdote_marks')}
             ON CONFLICT (account_id, anecdote_id) DO UPDATE SET updated_at = excluded.updated_at`,
          )
          .bind(id, now, JSON.stringify(body.done)),
      )
    }
    if (body.undone.length > 0) {
      statements.push(
        d1
          .prepare(
            `DELETE FROM anecdote_marks
             WHERE account_id = ?1 AND anecdote_id IN (SELECT value FROM json_each(?2))`,
          )
          .bind(id, JSON.stringify(body.undone)),
      )
    }
    const results = await d1.batch([
      ...statements,
      ...historyStatements(d1, id, now, ['anecdote']),
      d1.prepare(SELECT_ANECDOTE_MARKS).bind(id),
      listenerStatement(d1, id),
    ])
    const rows = (results.at(-2)!.results ?? []) as { id: number }[]
    notifyAccount(
      c,
      listenerOf(results.at(-1)),
      { type: 'planner', accountId: id, ...senderTab(c) },
      c.get('userId'),
    )
    return c.json<AnecdoteMarksResponse>({ done: rows.map((r) => r.id) })
  })

  /**
   * Map markers marked found, one blob per scene (services/map-marks.ts). No
   * `?at=`: the map has no time travel. The ETag is the answer's own (marks
   * don't move the account's data version). The map's routes read and write
   * `gdt-map` (services/map-db.ts): 503 `map_unavailable` on a site without it
   * or when it fails (onMapDb).
   */
  .get('/:id/map-marks', async (c) => {
    const id = idParam(c, 'id')
    const meter = new D1Meter()
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'view')
    const map = meter.wrap(requireMapDb(c.env))
    const answer = await onMapDb(() => readMapMarks(map, id))
    meter.report(c)
    const cached = checkEtag(c, await bodyEtag('mm', JSON.stringify(answer)))
    if (cached) return cached
    return c.json<MapMarksResponse>(answer)
  })

  /** `add` is applied before `remove`; answers the scene's new count. */
  .patch('/:id/map-marks', async (c) => {
    const id = idParam(c, 'id')
    const body = await parseJson(c, mapMarksPatch)
    const meter = new D1Meter()
    const d1 = meter.wrap(c.env.DB)
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'edit')
    const map = meter.wrap(requireMapDb(c.env))
    const { answer, listeners, changed } = await onMapDb(() => changeMapMarks(map, d1, id, body))
    meter.report(c)
    // No listeners: the read on gdt failed (logged), so no live event.
    if (changed && listeners) {
      notifyAccount(
        c,
        listeners,
        { type: 'planner', accountId: id, ...senderTab(c) },
        c.get('userId'),
      )
    }
    return c.json<MapMarksPatchResponse>(answer)
  })

  /**
   * A player's own marks from HoYoLAB's map (services/map-marks-import.ts):
   * (map id, point id) pairs translated by the private `map_import_ids`
   * table and merged into the marks like the PATCH. 503 `import_unavailable`
   * on a site whose table is empty. Never logs the pairs.
   */
  .post('/:id/map-marks/import', async (c) => {
    const id = idParam(c, 'id')
    const body = await parseJson(c, mapMarksImport, MAP_IMPORT_BODY_LIMIT)
    const meter = new D1Meter()
    const d1 = meter.wrap(c.env.DB)
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'edit')
    const map = meter.wrap(requireMapDb(c.env))
    // About six imports a minute per user (an import is one file set, not a stream).
    await rateLimit(c.env.RL_6, `map-import:user:${c.get('userId')}`)
    const { answer, listeners } = await onMapDb(() =>
      importMapMarks(map, d1, id, body.source, body.points),
    )
    meter.report(c)
    if (listeners) {
      notifyAccount(
        c,
        listeners,
        { type: 'planner', accountId: id, ...senderTab(c) },
        c.get('userId'),
      )
    }
    return c.json<MapMarksImportResponse>(answer)
  })

  /**
   * The chests Capture saw on the map, one blob per scene
   * (services/map-chests.ts). No `?at=`: the map has no time travel. The
   * ETag names the data version (a merge rides on an upload) and the store's
   * newest change (a hand change moves only that).
   */
  .get('/:id/map-chests', async (c) => {
    const id = idParam(c, 'id')
    const meter = new D1Meter()
    const account = await loadAccount(getDb(c.env.DB), c.get('userId'), id, 'view')
    const map = meter.wrap(requireMapDb(c.env))
    const answer = await onMapDb(() => readMapChests(map, id))
    meter.report(c)
    const cached = checkEtag(c, accountEtag(account, `map-chests.${chestsUpdatedAt(answer)}`))
    if (cached) return cached
    return c.json<MapChestsResponse>(answer)
  })

  /**
   * A hand opening of one chest Capture has seen, or back to seen (the map
   * card's button). 404 `chest_unknown` for a chest the store does not have.
   */
  .patch('/:id/map-chests', async (c) => {
    const id = idParam(c, 'id')
    const body = await parseJson(c, mapChestsPatch)
    const meter = new D1Meter()
    const d1 = meter.wrap(c.env.DB)
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'edit')
    const map = meter.wrap(requireMapDb(c.env))
    const { answer, listeners } = await onMapDb(() => changeMapChest(map, d1, id, body))
    meter.report(c)
    if (listeners) {
      notifyAccount(
        c,
        listeners,
        { type: 'planner', accountId: id, ...senderTab(c) },
        c.get('userId'),
      )
    }
    return c.json<MapChestsPatchResponse>(answer)
  })

  /**
   * The world objects Capture saw on the map, one blob per scene
   * (services/map-objects.ts): they only take wrong Found marks off
   * markers. The ETag names the data version and the store's newest change.
   */
  .get('/:id/map-objects', async (c) => {
    const id = idParam(c, 'id')
    const meter = new D1Meter()
    const account = await loadAccount(getDb(c.env.DB), c.get('userId'), id, 'view')
    const map = meter.wrap(requireMapDb(c.env))
    const answer = await onMapDb(() => readMapObjects(map, id))
    meter.report(c)
    const cached = checkEtag(c, accountEtag(account, `map-objects.${objectsUpdatedAt(answer)}`))
    if (cached) return cached
    return c.json<MapObjectsResponse>(answer)
  })

  /**
   * "Mark found" on a marker that objects Capture saw not done kept
   * unmarked: those objects are dismissed, and stop unmarking it until
   * Capture sees them in another state (objects the store does not have are
   * skipped).
   */
  .patch('/:id/map-objects', async (c) => {
    const id = idParam(c, 'id')
    const body = await parseJson(c, mapObjectsPatch)
    const meter = new D1Meter()
    const d1 = meter.wrap(c.env.DB)
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'edit')
    const map = meter.wrap(requireMapDb(c.env))
    const { answer, listeners } = await onMapDb(() => clearMapObjects(map, d1, id, body))
    meter.report(c)
    if (listeners) {
      notifyAccount(
        c,
        listeners,
        { type: 'planner', accountId: id, ...senderTab(c) },
        c.get('userId'),
      )
    }
    return c.json<MapObjectsPatchResponse>(answer)
  })

  .get('/:id/quest-marks', async (c) => {
    const id = idParam(c, 'id')
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'view')
    const at = atParam(c)
    if (at !== null) {
      return c.json<QuestMarksResponse>(
        await marksAtTime(c.env.DB, id, at, 'quest', 'quest_marks', 'quest_id'),
      )
    }
    const rows = await c.env.DB.prepare(SELECT_QUEST_MARKS).bind(id).all<{ id: number }>()
    return c.json<QuestMarksResponse>({ done: rows.results.map((r) => r.id) })
  })

  /** `done` is applied before `undone`, so an id in both ends up unmarked. */
  .patch('/:id/quest-marks', async (c) => {
    const id = idParam(c, 'id')
    const body = await parseJson(c, questMarksPatch)
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'edit')
    const d1 = c.env.DB
    const now = Date.now()
    const statements: D1PreparedStatement[] = []
    if (body.done.length > 0) {
      statements.push(
        // (A WHERE is needed: it resolves SQLite's INSERT … SELECT … ON CONFLICT parse ambiguity.)
        d1
          .prepare(
            `INSERT INTO quest_marks (account_id, quest_id, updated_at)
             SELECT ?1, value, ?2 FROM json_each(?3) WHERE ${room('quest_marks')}
             ON CONFLICT (account_id, quest_id) DO UPDATE SET updated_at = excluded.updated_at`,
          )
          .bind(id, now, JSON.stringify(body.done)),
      )
    }
    if (body.undone.length > 0) {
      statements.push(
        d1
          .prepare(
            `DELETE FROM quest_marks
             WHERE account_id = ?1 AND quest_id IN (SELECT value FROM json_each(?2))`,
          )
          .bind(id, JSON.stringify(body.undone)),
      )
    }
    const results = await d1.batch([
      ...statements,
      ...historyStatements(d1, id, now, ['quest']),
      d1.prepare(SELECT_QUEST_MARKS).bind(id),
      listenerStatement(d1, id),
    ])
    const rows = (results.at(-2)!.results ?? []) as { id: number }[]
    notifyAccount(
      c,
      listenerOf(results.at(-1)),
      { type: 'planner', accountId: id, ...senderTab(c) },
      c.get('userId'),
    )
    return c.json<QuestMarksResponse>({ done: rows.map((r) => r.id) })
  })

  .get('/:id/planner-targets', async (c) => {
    const id = idParam(c, 'id')
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'view')
    const at = atParam(c)
    if (at !== null) {
      const past = await readAt(c.env.DB, id, at, ['target', 'weapon'])
      return c.json<PlannerTargetsResponse>({
        targets: goalsAt(past.rows).targets,
        history: { since: past.since, recorded: past.recorded },
      })
    }
    return c.json<PlannerTargetsResponse>(await readPlannerTargets(c.env.DB, id))
  })

  /**
   * `remove` is applied before `upsert`. A weapon goal upserted with its id
   * may change weapon or owner (a goal moved to another character); its
   * hand-set current state stays unless the weapon changed.
   */
  .patch('/:id/planner-targets', async (c) => {
    const id = idParam(c, 'id')
    const body = await parseJson(c, plannerTargetsPatch)
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'edit')
    const d1 = c.env.DB
    const statements: D1PreparedStatement[] = []
    const removeGoals = body.remove.filter((r) => r.kind !== 'weapon')
    const removeWeapons = body.remove.flatMap((r) =>
      r.kind === 'weapon' ? [{ key: r.key, owner: r.owner, id: r.id ?? null }] : [],
    )
    if (removeGoals.length > 0) {
      const refs = removeGoals.map((r) => ({ kind: r.kind, key: r.key }))
      statements.push(
        d1
          .prepare(
            `DELETE FROM planner_targets
             WHERE account_id = ?1 AND EXISTS (
               SELECT 1 FROM json_each(?2) r
               WHERE json_extract(r.value, '$.kind') = planner_targets.kind
                 AND json_extract(r.value, '$.key') = planner_targets.key)`,
          )
          .bind(id, JSON.stringify(refs)),
      )
    }
    if (removeWeapons.length > 0) {
      statements.push(
        d1
          .prepare(`DELETE FROM planner_weapon_goals WHERE account_id = ?1 AND ${WEAPON_MATCH}`)
          .bind(id, JSON.stringify(removeWeapons)),
      )
    }
    const now = Date.now()
    const goals = body.upsert.filter((t) => t.kind !== 'weapon')
    const weapons = body.upsert.flatMap((t) =>
      t.kind === 'weapon'
        ? [{ id: t.id ?? null, key: t.key, owner: t.owner, target: t.target }]
        : [],
    )
    if (goals.length > 0) {
      const rows = goals.map((t) => ({ kind: t.kind, key: t.key, target: t.target }))
      statements.push(
        d1
          .prepare(
            `INSERT INTO planner_targets (account_id, kind, key, owner, target, updated_at)
             SELECT ?1, json_extract(value, '$.kind'), json_extract(value, '$.key'), '',
                    json_extract(value, '$.target'), ?2
             FROM json_each(?3) WHERE ${room('planner_targets')} OR EXISTS (
               SELECT 1 FROM planner_targets AS t WHERE t.account_id = ?1
                 AND t.kind = json_extract(value, '$.kind') AND t.key = json_extract(value, '$.key'))
             ON CONFLICT (account_id, kind, key, owner)
             DO UPDATE SET target = excluded.target, updated_at = excluded.updated_at`,
          )
          .bind(id, now, JSON.stringify(rows)),
      )
    }
    if (weapons.length > 0) {
      // No id: the first goal with that weapon and owner, else a new one.
      statements.push(
        d1
          .prepare(
            `INSERT INTO planner_weapon_goals (account_id, id, key, owner, target, updated_at)
             SELECT ?1,
                    COALESCE(json_extract(value, '$.id'),
                      (SELECT g.id FROM planner_weapon_goals AS g
                       WHERE g.account_id = ?1 AND g.key = json_extract(value, '$.key')
                         AND g.owner = json_extract(value, '$.owner')
                       ORDER BY g.rowid LIMIT 1),
                      lower(hex(randomblob(6)))),
                    json_extract(value, '$.key'), json_extract(value, '$.owner'),
                    json_extract(value, '$.target'), ?2
             FROM json_each(?3) WHERE ${room('planner_weapon_goals')} OR EXISTS (
               SELECT 1 FROM planner_weapon_goals AS g WHERE g.account_id = ?1
                 AND g.id = json_extract(value, '$.id'))
             ON CONFLICT (account_id, id) DO UPDATE SET
               current = CASE WHEN planner_weapon_goals.key = excluded.key
                 THEN planner_weapon_goals.current END,
               key = excluded.key, owner = excluded.owner,
               target = excluded.target, updated_at = excluded.updated_at`,
          )
          .bind(id, now, JSON.stringify(weapons)),
      )
    }
    const results = await d1.batch([
      ...statements,
      ...historyStatements(d1, id, now, ['target', 'weapon']),
      d1.prepare(SELECT_TARGETS).bind(id),
      listenerStatement(d1, id),
    ])
    const rows = (results.at(-2)!.results ?? []) as unknown as TargetRow[]
    notifyAccount(
      c,
      listenerOf(results.at(-1)),
      { type: 'planner', accountId: id, ...senderTab(c) },
      c.get('userId'),
    )
    return c.json<PlannerTargetsResponse>({ targets: toTargets(rows) })
  })

  .get('/:id/planner-state', async (c) => {
    const id = idParam(c, 'id')
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'view')
    const at = atParam(c)
    if (at !== null) {
      // The goals' hand-set states then; hand edits of material counts are
      // kept only against the newest capture, so the past has none.
      const past = await readAt(c.env.DB, id, at, ['target', 'weapon'])
      return c.json<PlannerStateResponse>({
        capturedAt: null,
        adjustments: [],
        overrides: goalsAt(past.rows).overrides,
        history: { since: past.since, recorded: past.recorded },
      })
    }
    return c.json<PlannerStateResponse>(await readPlannerState(c.env.DB, id))
  })

  /**
   * Hand edits, all or nothing: every write is conditional on `base` still
   * being the newest capture, in the same batch, so a capture that lands
   * first turns the request into a 409 with nothing written.
   */
  .patch('/:id/planner-state', async (c) => {
    const id = idParam(c, 'id')
    const body = await parseJson(c, plannerStatePatch)
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'edit')
    const d1 = c.env.DB
    const now = Date.now()
    const when = `${CAPTURED} = ?2`
    // The capture the bag is from: older than `base` when the newest left
    // materials out (Capture's gi_off), which replaces no edit.
    const bagBase = Math.min(body.bagBase ?? body.base, body.base)
    const statements: D1PreparedStatement[] = [
      // Edits a newer capture has replaced.
      d1
        .prepare(
          `DELETE FROM inventory_adjustments
           WHERE account_id = ?1 AND base_seen_at < ?3 AND ${when}`,
        )
        .bind(id, body.base, bagBase),
    ]
    const sets = body.inventory
      .filter((change) => change.set !== undefined)
      .map((change) => ({ key: change.key, set: change.set ?? null, add: change.add ?? 0 }))
    const adds = body.inventory
      .filter((change) => change.set === undefined)
      .map((change) => ({ key: change.key, add: change.add ?? 0 }))
    if (sets.length > 0) {
      statements.push(
        d1
          .prepare(
            `INSERT INTO inventory_adjustments
               (account_id, key, delta, set_value, base_seen_at, updated_at)
             SELECT ?1, json_extract(value, '$.key'), json_extract(value, '$.add'),
                    json_extract(value, '$.set'), ?2, ?3
             FROM json_each(?4) WHERE ${when} AND ${room('inventory_adjustments')}
             ON CONFLICT (account_id, key) DO UPDATE SET
               delta = excluded.delta, set_value = excluded.set_value,
               base_seen_at = excluded.base_seen_at, updated_at = excluded.updated_at`,
          )
          .bind(id, body.base, now, JSON.stringify(sets)),
      )
    }
    if (adds.length > 0) {
      statements.push(
        d1
          .prepare(
            `INSERT INTO inventory_adjustments
               (account_id, key, delta, set_value, base_seen_at, updated_at)
             SELECT ?1, json_extract(value, '$.key'), json_extract(value, '$.add'), NULL, ?2, ?3
             FROM json_each(?4) WHERE ${when} AND ${room('inventory_adjustments')}
             ON CONFLICT (account_id, key) DO UPDATE SET
               delta = max(-1000000000000, min(1000000000000,
                 inventory_adjustments.delta + excluded.delta)),
               base_seen_at = excluded.base_seen_at, updated_at = excluded.updated_at`,
          )
          .bind(id, body.base, now, JSON.stringify(adds)),
      )
    }
    if (body.inventory.length > 0) {
      // An edit that adds up to nothing is no edit.
      statements.push(
        d1
          .prepare(
            `DELETE FROM inventory_adjustments
             WHERE account_id = ?1 AND set_value IS NULL AND delta = 0`,
          )
          .bind(id),
      )
    }
    // Goals only: an override for a goal removed meanwhile has nothing to land on.
    const characters = body.current.flatMap((o) =>
      o.kind === 'weapon' ? [] : [{ kind: o.kind, key: o.key, current: o.current }],
    )
    const weapons = body.current.flatMap((o) =>
      o.kind === 'weapon'
        ? [{ id: o.id ?? null, key: o.key, owner: o.owner, current: o.current }]
        : [],
    )
    if (characters.length > 0) {
      const match = `json_extract(r.value, '$.kind') = planner_targets.kind
        AND json_extract(r.value, '$.key') = planner_targets.key`
      statements.push(
        d1
          .prepare(
            `UPDATE planner_targets
             SET current = (SELECT json_extract(r.value, '$.current') FROM json_each(?3) AS r
                            WHERE ${match})
             WHERE account_id = ?1 AND ${when}
               AND EXISTS (SELECT 1 FROM json_each(?3) AS r WHERE ${match})`,
          )
          .bind(id, body.base, JSON.stringify(characters)),
      )
    }
    if (weapons.length > 0) {
      const match = `CASE WHEN json_extract(r.value, '$.id') IS NOT NULL
        THEN json_extract(r.value, '$.id') = planner_weapon_goals.id
        ELSE json_extract(r.value, '$.key') = planner_weapon_goals.key
          AND json_extract(r.value, '$.owner') = planner_weapon_goals.owner END`
      statements.push(
        d1
          .prepare(
            `UPDATE planner_weapon_goals
             SET current = (SELECT json_extract(r.value, '$.current') FROM json_each(?3) AS r
                            WHERE ${match})
             WHERE account_id = ?1 AND ${when}
               AND EXISTS (SELECT 1 FROM json_each(?3) AS r WHERE ${match})`,
          )
          .bind(id, body.base, JSON.stringify(weapons)),
      )
    }
    const results = await d1.batch([
      ...statements,
      // Only the goals' hand-set states are history (material edits follow captures).
      ...historyStatements(d1, id, now, ['target', 'weapon']),
      d1.prepare(`SELECT ${CAPTURED} AS captured`).bind(id),
      d1.prepare(SELECT_ADJUSTMENTS).bind(id),
      d1.prepare(SELECT_OVERRIDES).bind(id),
      listenerStatement(d1, id),
    ])
    const [captured, adjustments, overrides, listener] = results.slice(-4)
    const state = plannerState(captured, adjustments, overrides)
    if ((state.capturedAt ?? 0) !== body.base) {
      throw new ApiError(409, 'capture_changed', 'A newer capture arrived; nothing was changed')
    }
    notifyAccount(
      c,
      listenerOf(listener),
      { type: 'planner', accountId: id, ...senderTab(c) },
      c.get('userId'),
    )
    return c.json<PlannerStateResponse>(state)
  })

  .get('/:id/planner-tasks', async (c) => {
    const id = idParam(c, 'id')
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'view')
    return c.json<PlannerTasksResponse>(await readPlannerTasks(c.env.DB, id))
  })

  /** `remove` is applied before `upsert`; a task is written whole. */
  .patch('/:id/planner-tasks', async (c) => {
    const id = idParam(c, 'id')
    const body = await parseJson(c, plannerTasksPatch)
    await assertAccount(getDb(c.env.DB), c.get('userId'), id, 'edit')
    const d1 = c.env.DB
    const statements: D1PreparedStatement[] = []
    if (body.remove.length > 0) {
      statements.push(
        d1
          .prepare(
            `DELETE FROM planner_tasks WHERE account_id = ?1 AND EXISTS (
               SELECT 1 FROM json_each(?2) r
               WHERE json_extract(r.value, '$.kind') = planner_tasks.kind
                 AND json_extract(r.value, '$.id') = planner_tasks.id)`,
          )
          .bind(id, JSON.stringify(body.remove)),
      )
    }
    if (body.upsert.length > 0) {
      const rows = body.upsert.map(({ kind, id: taskId, ...data }) => ({
        kind,
        id: taskId,
        data: JSON.stringify(data),
      }))
      statements.push(
        d1
          .prepare(
            `INSERT INTO planner_tasks (account_id, kind, id, data, updated_at)
             SELECT ?1, json_extract(value, '$.kind'), json_extract(value, '$.id'),
                    json_extract(value, '$.data'), ?2
             FROM json_each(?3) WHERE ${room('planner_tasks')} OR EXISTS (
               SELECT 1 FROM planner_tasks AS t WHERE t.account_id = ?1
                 AND t.kind = json_extract(value, '$.kind') AND t.id = json_extract(value, '$.id'))
             ON CONFLICT (account_id, kind, id)
             DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
          )
          .bind(id, Date.now(), JSON.stringify(rows)),
      )
    }
    const results = await d1.batch([
      ...statements,
      d1.prepare(SELECT_TASKS).bind(id),
      listenerStatement(d1, id),
    ])
    const rows = (results.at(-2)!.results ?? []) as unknown as TaskRow[]
    notifyAccount(
      c,
      listenerOf(results.at(-1)),
      { type: 'planner', accountId: id, ...senderTab(c) },
      c.get('userId'),
    )
    return c.json<PlannerTasksResponse>({ tasks: toTasks(rows) })
  })
