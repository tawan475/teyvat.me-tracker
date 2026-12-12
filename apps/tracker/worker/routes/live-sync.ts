/**
 * Live sync routes (docs/plans/live-sync.md; contract §13).
 *
 * - `POST /api/irminsul/changes` (`liveChanges`, mounted before the
 *   Bearer-only irminsul router): one GOOD-X delta from irminsul, by its
 *   Bearer token or its import key (lib/uploader), routed by the batch's
 *   `uid` like an import. Answers per §13: stored (`collapse`, `watching`),
 *   a duplicate, `live: false` (the account's live sync is off), 409
 *   `resync`, 429 `daily_live_limit`.
 * - `POST /api/irminsul/attach` (Capture 1.17.21, @gdt/shared live/attach):
 *   the endgame parts the game sends only when a screen is opened, written
 *   into the session's newest snapshot (services/attach).
 * - `POST /api/irminsul/chests` (gi-chests contract, addition 2; gi-objects
 *   contract v1): new and changed `gi_chests` entries and `gi_objects`
 *   sightings between snapshots, merged into the account's chests and world
 *   objects on the map at once (services/map-chests, map-objects), never
 *   journaled.
 * - `GET/DELETE /api/accounts/:id/live` and `/points` (`liveAccounts`): the
 *   owner's journal and chart points, and deleting them.
 */

import {
  ATTACH_MAX_BYTES,
  MAX_DELTA_BYTES,
  attachRequestSchema,
  goodDeltaSchema,
  normalizeChests,
  normalizeEndgame,
  readObjects,
  type AttachResponse,
  type LiveChangesResponse,
  type LiveChestsResponse,
  type LiveJournalResponse,
  type LivePointsResponse,
} from '@gdt/shared'
import { Hono, type Context } from 'hono'
import { getDb } from '../db/client'
import type { AppEnv } from '../env'
import { bodyEtag } from '../lib/etag'
import { ApiError, idParam } from '../lib/http'
import { D1Meter } from '../lib/meter'
import { requireUser } from '../lib/session'
import { uploaderAccount, uploaderOf, uploaderUserId } from '../lib/uploader'
import { loadAccount, pickByUid, type KeyAccount, type UploadOwner } from '../services/accounts'
import {
  listenerOf,
  listenerStatement,
  notifyAccount,
  type Listener,
  notifyAccountLater,
  tellLiveBatch,
} from '../services/live'
import { deltaFacts } from '../services/alerts'
import { attachEndgame } from '../services/attach'
import {
  deleteJournalStatements,
  deletePointsStatements,
  liveDb,
  readJournal,
  readPoints,
  storeBatch,
} from '../services/live-sync'
import { utcDay } from '../services/upload-limits'
import {
  CHEST_ROWS_SQL,
  liveChestsTakenAt,
  mergeChestsAlone,
  type ChestRow,
} from '../services/map-chests'
import { mergeObjectsAlone, objectRowsStatement, type ObjectRow } from '../services/map-objects'
import { onMapDb, requireMapDb } from '../services/map-db'

/** The request body as text, refused past `max` bytes (gzip allowed). */
async function readBodyText(
  c: Context<AppEnv>,
  max: number,
  tooLarge: () => ApiError,
): Promise<string> {
  const declared = Number(c.req.header('content-length') ?? 0)
  if (declared > max) throw tooLarge()
  const body = c.req.raw.body
  if (!body) throw new ApiError(400, 'invalid_json', 'Expected a JSON body')
  const gzip = c.req.header('content-encoding') === 'gzip'
  const reader = (gzip ? body.pipeThrough(new DecompressionStream('gzip')) : body).getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > max) {
      await reader.cancel()
      throw tooLarge()
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.length
  }
  return new TextDecoder().decode(bytes)
}

/** The request body as text, refused past MAX_DELTA_BYTES (gzip allowed). */
function readDeltaText(c: Context<AppEnv>): Promise<string> {
  return readBodyText(
    c,
    MAX_DELTA_BYTES,
    () =>
      new ApiError(413, 'batch_too_large', 'A batch is at most 512 KB: send a snapshot instead'),
  )
}

export const liveChanges = new Hono<AppEnv>().post('/changes', async (c) => {
  const owner = await uploaderOf(c, c.env.LIVE_LIMITER, 'live')
  let input: unknown
  try {
    input = JSON.parse(await readDeltaText(c))
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(400, 'invalid_json', 'The batch is not valid JSON')
  }
  const parsed = goodDeltaSchema.safeParse(input)
  if (!parsed.success) {
    throw new ApiError(400, 'invalid_batch', parsed.error.issues[0]?.message ?? 'Invalid batch')
  }
  const delta = parsed.data
  const live = liveDb(c.env)
  // A UID the user has no account for yet: its first snapshot makes one.
  const account = uploaderAccount(owner, String(delta.uid))
  if (!account) throw new ApiError(409, 'resync', 'No account for this UID yet: send a snapshot')
  if (!live) {
    return c.json<LiveChangesResponse>({ ok: false, live: false })
  }
  const userId = uploaderUserId(owner)
  const [stored, listening] = await Promise.all([
    storeBatch(live, { id: account.id, userId: account.user_id ?? userId }, delta),
    listenerStatement(c.env.DB, account.id).all(),
  ])
  if (stored.duplicate) {
    return c.json<LiveChangesResponse>({ ok: true, duplicate: true, seq: stored.seq })
  }
  const listeners = listenerOf(listening)
  // Alert facts only when the batch has one; the account's name, UID and
  // server ride along with it (a rename reaches the alert text at the next
  // real fact).
  const found = deltaFacts(delta.changes, delta.at, undefined)
  const facts =
    Object.keys(found).length > 0
      ? { ...found, name: account.name, uid: account.uid, server: account.server }
      : {}
  // `watching`: a page of someone who can see the account is in view (not
  // just open in a hidden tab); the hubs that hear the batch say so.
  const watching = await tellLiveBatch(
    c,
    listeners,
    account.id,
    {
      type: 'live',
      accountId: account.id,
      seq: stored.seq,
      ...(stored.batch ? { batch: stored.batch } : {}),
    },
    facts,
  )
  return c.json<LiveChangesResponse>({
    ok: true,
    seq: stored.seq,
    collapse: stored.collapse,
    watching,
  })
})

liveChanges.post('/attach', async (c) => {
  const owner = await uploaderOf(c, c.env.LIVE_LIMITER, 'attach')
  let input: unknown
  try {
    input = JSON.parse(
      await readBodyText(
        c,
        ATTACH_MAX_BYTES,
        () => new ApiError(413, 'attach_too_large', 'An attach is at most 128 KB'),
      ),
    )
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(400, 'invalid_json', 'The attach is not valid JSON')
  }
  const parsed = attachRequestSchema.safeParse(input)
  if (!parsed.success) {
    throw new ApiError(400, 'invalid_attach', parsed.error.issues[0]?.message ?? 'Invalid attach')
  }
  const endgame = normalizeEndgame(parsed.data.gi_endgame)
  if (!endgame) throw new ApiError(400, 'invalid_endgame', 'gi_endgame has nothing valid in it')
  const account = uploaderAccount(owner, String(parsed.data.uid))
  if (!account) throw new ApiError(404, 'no_snapshot', 'No account for this UID yet')
  const attached = await attachEndgame(c.env.DB, account.id, parsed.data.session, endgame)
  if (attached.dataVersion !== null) {
    notifyAccount(
      c,
      attached.listeners,
      {
        type: 'data',
        accountId: account.id,
        dataVersion: attached.dataVersion,
        takenAt: attached.takenAt,
      },
      uploaderUserId(owner),
    )
  }
  return c.json<AttachResponse>({
    ok: true,
    snapshotId: attached.snapshotId,
    takenAt: attached.takenAt,
    dataVersion: attached.dataVersion ?? 0,
    stored: attached.stored,
  })
})

/**
 * A chest send's body at most, unpacked: the contract's 5,000 seen and 2,000
 * opened entries with 32 drop pairs each fit with room to spare.
 */
const CHESTS_MAX_BYTES = 2_000_000

/** A body's `uid` (a number, or its digits as text): undefined when absent, null when not one. */
function chestsUid(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9]\d{0,17}$/.test(value)) return value
  return null
}

/**
 * The account a chest send goes to, like a snapshot of the same credential
 * but never making one: an account key or a device set to one account =
 * that account; a user key or a device in UID mode = the account with the
 * body's `uid` (422 `uid_required` without one, 404 `no_account` when there
 * is none yet: the snapshot makes it; 403 for a match shared to view only).
 */
function chestsAccount(owner: UploadOwner, uid: string | undefined): KeyAccount {
  if (owner.scope === 'account') return owner.account
  if (uid === undefined) {
    throw new ApiError(422, 'uid_required', 'Send uid (gi_player.uid) to route chests by UID')
  }
  const account = pickByUid(owner.accounts, uid)
  if (!account) throw new ApiError(404, 'no_account', 'No account for this UID yet')
  return account
}

liveChanges.post('/chests', async (c) => {
  // LIVE_LIMITER (20 a minute), in a key space of its own for both credentials:
  // chest sends (one per opening, at once) never make a live batch 429.
  const owner = await uploaderOf(c, c.env.LIVE_LIMITER, 'chests', true)
  const meter = new D1Meter()
  const map = meter.wrap(requireMapDb(c.env))
  let input: unknown
  try {
    input = JSON.parse(
      await readBodyText(
        c,
        CHESTS_MAX_BYTES,
        () => new ApiError(413, 'chests_too_large', 'A chest send is at most 2 MB'),
      ),
    )
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(400, 'invalid_json', 'The chest send is not valid JSON')
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError(400, 'invalid_chests', 'Expected {uid?, session?, gi_chests?, gi_objects?}')
  }
  const body = input as Record<string, unknown>
  const uid = chestsUid(body.uid)
  if (uid === null) throw new ApiError(400, 'invalid_uid', 'uid is a UID number')
  const account = chestsAccount(owner, uid)
  // The readers the import uses: a bad list is dropped, never the request.
  const chests = normalizeChests(body.gi_chests)
  // gi_objects (contract v1, "Limits"): a bad list is dropped and named in `warnings`.
  const objects = body.gi_objects === undefined ? null : readObjects(body.gi_objects)
  const warnings = body.gi_objects !== undefined && !objects ? ['invalid_objects'] : []
  const withObjects = objects && objects.seen.length > 0 ? objects : null
  const stored =
    (chests?.seen?.length ?? 0) + (chests?.opened?.length ?? 0) + (withObjects?.seen.length ?? 0)
  const main = meter.wrap(c.env.DB)
  let changed = false
  // Read once for the send: the chests' merge reads them when it writes.
  let listener: { listener: Listener[] | undefined; share?: boolean | null } | undefined
  // Both lists: both reads in one round trip.
  let chestRows: ChestRow[] | undefined
  let objectRows: ObjectRow[] | undefined
  if (chests && withObjects) {
    const [chestRead, objectRead] = await onMapDb(() =>
      map.batch([
        map.prepare(CHEST_ROWS_SQL).bind(account.id),
        objectRowsStatement(map, account.id, withObjects),
      ]),
    )
    chestRows = chestRead!.results as ChestRow[]
    objectRows = objectRead!.results as ObjectRow[]
  }
  if (chests) {
    const merged = await onMapDb(() =>
      mergeChestsAlone(map, main, account.id, chests, liveChestsTakenAt(chests, Date.now()), {
        bump: false,
        rows: chestRows,
      }),
    )
    changed ||= merged.changed
    if (merged.changed) listener = { listener: merged.listener, share: merged.share }
  }
  if (withObjects) {
    const merged = await onMapDb(() =>
      mergeObjectsAlone(map, main, account.id, withObjects, { rows: objectRows, listener }),
    )
    changed ||= merged.changed
    if (merged.changed) listener ??= { listener: merged.listener }
  }
  // The account's open maps re-read the chests and objects (after the answer, never failing it).
  if (changed) {
    notifyAccount(
      c,
      listener?.listener,
      { type: 'map', accountId: account.id },
      uploaderUserId(owner),
    )
  }
  meter.report(c)
  return c.json<LiveChestsResponse>(warnings.length ? { stored, warnings } : { stored })
})

const DAY = /^\d{4}-\d{2}-\d{2}$/

export const liveAccounts = new Hono<AppEnv>()
  .use(requireUser)

  /** The open journal, merged; ETag = base + seq. Live sync off: `open: false`. */
  .get('/:id/live', async (c) => {
    const account = await loadAccount(getDb(c.env.DB), c.get('userId'), idParam(c, 'id'), 'view')
    const live = liveDb(c.env)
    c.header('Cache-Control', 'private, no-cache')
    if (!live) {
      return c.json<LiveJournalResponse>({ open: false })
    }
    const { response, etag } = await readJournal(live, account.id)
    c.header('ETag', etag)
    const match = c.req.header('if-none-match')
    if (match && match.split(/\s*,\s*/).includes(etag)) return c.body(null, 304)
    return c.json<LiveJournalResponse>(response)
  })

  /** Ends the open journal: the pages show the newest snapshot again. */
  .delete('/:id/live', async (c) => {
    const account = await loadAccount(getDb(c.env.DB), c.get('userId'), idParam(c, 'id'), 'own')
    const live = liveDb(c.env)
    if (live) await live.batch(deleteJournalStatements(live, account.id))
    notifyAccountLater(c, account.id, { type: 'live', accountId: account.id, seq: 0 })
    return c.body(null, 204)
  })

  /** Chart points, `?from=YYYY-MM-DD&to=YYYY-MM-DD` (UTC days; default: the last 400 days). */
  .get('/:id/points', async (c) => {
    const account = await loadAccount(getDb(c.env.DB), c.get('userId'), idParam(c, 'id'), 'view')
    const live = liveDb(c.env)
    const today = utcDay(Date.now())
    const from = DAY.test(c.req.query('from') ?? '')
      ? c.req.query('from')!
      : utcDay(Date.now() - 400 * 86_400_000)
    const to = DAY.test(c.req.query('to') ?? '') ? c.req.query('to')! : today
    const points = live ? await readPoints(live, account.id, from, to) : []
    const body = JSON.stringify({ points } satisfies LivePointsResponse)
    const etag = await bodyEtag('points', body)
    c.header('ETag', etag)
    c.header('Cache-Control', 'private, no-cache')
    const match = c.req.header('if-none-match')
    if (match && match.split(/\s*,\s*/).includes(etag)) return c.body(null, 304)
    c.header('Content-Type', 'application/json; charset=utf-8')
    return c.body(body)
  })

  /** Deletes chart points: `?day=YYYY-MM-DD` one day, without it every day. */
  .delete('/:id/points', async (c) => {
    const account = await loadAccount(getDb(c.env.DB), c.get('userId'), idParam(c, 'id'), 'own')
    const day = c.req.query('day')
    if (day !== undefined && !DAY.test(day)) {
      throw new ApiError(400, 'invalid_day', 'day is YYYY-MM-DD')
    }
    const live = liveDb(c.env)
    if (live) await live.batch(deletePointsStatements(live, account.id, day))
    notifyAccountLater(c, account.id, { type: 'live', accountId: account.id, seq: 0 })
    return c.body(null, 204)
  })
