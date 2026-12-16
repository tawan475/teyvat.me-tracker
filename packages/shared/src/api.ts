/**
 * Request schemas and response shapes for /api. The Worker validates with
 * these schemas and the browser builds requests against the same ones.
 */

import type { DeviceAlerts, PresenceResponseForAccount } from './alerts'
import { z } from 'zod'
import type { WishLive } from './wish/live'
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from './password'
import { ALL_PARTS_NOTE, OFF_SECTIONS, REMOVABLE_PARTS, type RemovablePart } from './off'
import { MAP_MARK_LIMITS } from './map-marks'
import {
  MAP_REPORT_LIMITS,
  MAP_REPORT_REASONS,
  MAP_REPORT_SOURCES,
  MAP_REPORT_STATUS_FROM,
  isReportPointId,
} from './map-reports'
import {
  MAX_FAVORITE_CHARACTERS,
  MAX_MAP_AREAS,
  MAX_MAP_HIDE_FOUND,
  MAX_MAP_KINDS,
  MAX_MAP_TRACK,
  MAX_PROGRESSION_GRAPHS,
  SITE_LANGUAGES,
  TAB_BAR_MAX,
  TAB_BAR_MIN,
} from './settings'
import type { OAuthProvider } from './oauth'
import type {
  AccountSettings,
  DeltaChange,
  GiCapture,
  SessionUpload,
  SignupMode,
  SnapshotSummary,
  UserSettings,
} from './index'

export const usernameSchema = z
  .string()
  .trim()
  .min(3, 'At least 3 characters')
  .max(32, 'At most 32 characters')
  .regex(/^[A-Za-z0-9_.-]+$/, 'Letters, digits, dot, dash and underscore only')

export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email())

/** Not trimmed or normalised here: the Worker hashes exactly what was typed (NFKC). */
export const passwordSchema = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `At least ${MIN_PASSWORD_LENGTH} characters`)
  .max(MAX_PASSWORD_LENGTH, `At most ${MAX_PASSWORD_LENGTH} characters`)

/**
 * The human check's token (Cloudflare Turnstile), on the forms that ask for
 * one while the server has it on (`OAuthProvidersResponse.turnstileSiteKey`).
 */
export const turnstileToken = z.string().max(2048).optional()

export const registerRequest = z.object({
  username: usernameSchema,
  /** Optional; empty means none. Ignored while the email features are off. */
  email: emailSchema.nullish().or(z.literal('').transform(() => null)),
  password: passwordSchema,
  turnstile: turnstileToken,
  /** This browser holds a guest account with data (README "Guest mode"): kept as `users.from_guest`. */
  guest: z.boolean().optional(),
})

/** Username or email. */
export const loginName = z.string().trim().toLowerCase().min(1).max(254)

/** An existing password: only bounded, since older rules may have allowed it. */
const anyPassword = z.string().min(1).max(MAX_PASSWORD_LENGTH)

export const loginRequest = z.object({
  login: loginName,
  password: anyPassword,
  turnstile: turnstileToken,
})

export const changePasswordRequest = z.object({
  currentPassword: anyPassword,
  newPassword: passwordSchema,
})

/**
 * Changes the login names. Omitted fields stay as they are; an empty or null
 * email removes it. While the email features are off, an email can only be
 * removed (another address is 403 `email_paused`).
 */
export const updateProfileRequest = z
  .object({
    username: usernameSchema.optional(),
    email: emailSchema.nullish().or(z.literal('').transform(() => null)),
  })
  .refine((body) => body.username !== undefined || body.email !== undefined, {
    message: 'Nothing to change',
  })

/** A one-time link's token: 32 random bytes, base64url (what `?token=` carries). */
export const linkToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid link')

/** `POST /api/auth/verify-email` and `/reset-password/check`. */
export const linkTokenRequest = z.object({ token: linkToken })

/** `POST /api/auth/forgot-password`: a username or email. */
export const forgotPasswordRequest = z.object({ login: loginName })

/** `POST /api/auth/reset-password`: the new password follows the sign-up rules. */
export const resetPasswordRequest = z.object({ token: linkToken, password: passwordSchema })

/** `POST /api/auth/password/set`: a first password for an account that has none. */
export const setPasswordRequest = z.object({ password: passwordSchema })

// Zod-free, for the app's startup: ./oauth.
export { OAUTH_PROVIDERS, OAUTH_PROVIDER_LABELS, type OAuthProvider } from './oauth'

/**
 * Where a sign-in may land afterwards: a path inside the app, or irminsul's
 * consent page (/link), printable ASCII only.
 */
export const appPath = z
  .string()
  // /link carries irminsul's query, its PC name percent-encoded (up to ~600).
  .max(2048)
  .regex(/^\/(?:app|link)(?:[/?#][!-~]*)?$/)

/**
 * `POST /api/auth/oauth/:provider/start`: sign in (linking from Settings is
 * `POST …/:provider/link`, no body).
 */
export const oauthStartRequest = z.object({ next: appPath.optional() })

/** `POST /api/auth/oauth/pending/register`: a new account for the pending identity. */
export const oauthRegisterRequest = z.object({
  username: usernameSchema,
  /**
   * Also set the provider's email as the account's (unconfirmed, a link is
   * mailed). Ignored while the email features are off.
   */
  useEmail: z.boolean().default(false),
  turnstile: turnstileToken,
  /** As `registerRequest.guest`. */
  guest: z.boolean().optional(),
})

export const GENSHIN_SERVERS = ['AMERICA', 'EUROPE', 'ASIA', 'SAR'] as const
export type GenshinServer = (typeof GENSHIN_SERVERS)[number]

const REGION_DIGIT: Record<string, GenshinServer> = {
  '6': 'AMERICA',
  '7': 'EUROPE',
  '8': 'ASIA',
  '9': 'SAR',
}

/**
 * The server a UID belongs to. Nine-digit UIDs lead with the region digit;
 * ten-digit ones (a region that ran out of nine) are 1 and then it, so
 * 18xxxxxxxx is Asia. China's (1, 2, 5) and anything else: null.
 */
export function serverFromUid(uid: string): GenshinServer | null {
  if (!/^\d{9,10}$/.test(uid)) return null
  const digit = uid.length === 10 ? (uid[0] === '1' ? uid[1]! : '') : uid[0]!
  return REGION_DIGIT[digit] ?? null
}

export const accountInput = z.object({
  name: z.string().trim().max(64).nullable().optional(),
  uid: z
    .string()
    .trim()
    .regex(/^\d{9,10}$/, 'A UID is 9 or 10 digits')
    .nullable()
    .optional()
    .or(z.literal('').transform(() => null)),
  server: z.enum(GENSHIN_SERVERS).nullable().optional(),
})

export const snapshotIdsRequest = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(1000),
})

/**
 * `POST /api/accounts/:id/snapshots/compact`: keep one snapshot per day or
 * week (the newest of each, on the viewer's clock) and delete the rest at
 * once, no trash (see ./compact). `dryRun` only counts.
 */
export const compactRequest = z.object({
  keep: z.enum(['day', 'week']),
  offsetMinutes: z.number().int().min(-900).max(900),
  before: z.number().int().min(0).nullish(),
  dryRun: z.boolean().optional(),
})
export type CompactRequest = z.infer<typeof compactRequest>

export interface CompactResponse {
  kept: number
  removed: number
  dryRun: boolean
}

/**
 * `GET /api/accounts/:id/parts` (owner): what each removable part holds in
 * the stored history, for the remove dialog. `guard` names the history the
 * counts are of; the removal is refused when it changed meanwhile.
 */
export interface PartsResponse {
  /** Snapshots in all, those in the trash too (a removal cleans them as well). */
  total: number
  guard: string
  /** Whether the account has live sync (the dialog counts its rows). */
  live: boolean
  parts: PartCountResponse[]
}

export interface PartCountResponse {
  part: RemovablePart
  /** Snapshots that hold it, those in the trash too. */
  snapshots: number
  /** How many of them are in the trash (absent from older servers: 0). */
  trashed?: number
  /** When the newest of them was taken (null: none). */
  lastAt: number | null
  /** About how many bytes it takes. */
  bytes: number
  /** Changes of it in the open live journal. */
  liveChanges: number
  /** Chests in the account's chest store (`chests` only: it is in no snapshot). */
  records?: number
}

/** The word typed to confirm a removal (English in every language). */
export const REMOVE_PART_WORD = 'REMOVE'

export const removePartRequest = z
  .object({
    part: z.enum(REMOVABLE_PARTS),
    confirm: z.literal(REMOVE_PART_WORD),
    guard: z.string().max(64),
  })
  .strict()
export type RemovePartRequest = z.infer<typeof removePartRequest>

/** `POST /api/accounts/:id/parts/remove`: what went. */
export interface RemovePartResponse {
  part: RemovablePart
  /** Snapshots it was removed from, those in the trash too. */
  snapshots: number
  /** Bytes the account stores less. */
  freed: number
  /** Changes dropped from the open live journal. */
  liveChanges: number
  removedAt: number
}

/**
 * `POST /api/accounts/:id/parts/hide` (owner): hides a "Not shared" note until
 * it changes. A removable part's, a build section's (characters, weapons,
 * artifacts, materials: their pages' and the Planner's), or Overview's `all`.
 */
export const hidePartNoteRequest = z
  .object({
    key: z.union([z.enum(REMOVABLE_PARTS), z.enum(OFF_SECTIONS), z.literal(ALL_PARTS_NOTE)]),
  })
  .strict()
export type HidePartNoteRequest = z.infer<typeof hidePartNoteRequest>

/** What is stored, by kind: snapshot sections, the artifact catalog, wish history. */
export interface StorageSplit {
  sectionBytes: number
  catalogBytes: number
  wishBytes: number
}

export interface UsageAccount extends StorageSplit {
  id: number
  snapshots: number
  /** Snapshots in the trash (they still hold their sections until purged). */
  trash: number
  wishPulls: number
  rawBytes: number
}

/**
 * `GET /api/me/usage`: what the user's own accounts store against their
 * storage quota (shared accounts count on their owner), the split, and the
 * bytes live sync keeps beside it.
 */
export interface UsageResponse extends StorageSplit {
  /** The split summed: what the quota counts. */
  storedBytes: number
  storageQuota: number
  liveBytes: number
  accounts: UsageAccount[]
}

/** A GOOD key (character, weapon or material), as irminsul writes them. */
export const goodKeySchema = z.string().regex(/^[A-Za-z0-9]{1,64}$/, 'Not a GOOD key')

/** A typed y axis end on a progression graph: any count the game could hold. */
const axisNumber = z.number().finite().min(-1e15).max(1e15)

export const userSettingsPatch = z
  .object({
    theme: z.enum(['system', 'light', 'dark']),
    use24Hour: z.boolean(),
    language: z.enum(['system', ...SITE_LANGUAGES]),
    tabBar: z
      .array(z.string().regex(/^[a-z][a-zA-Z]{0,23}$/))
      .min(TAB_BAR_MIN)
      .max(TAB_BAR_MAX)
      .refine((pages) => new Set(pages).size === pages.length, 'Each page once'),
    progressionGraphs: z
      .array(
        z
          .object({
            figure: z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,31}$/),
            from: z.union([z.enum(['auto', 'zero']), axisNumber]),
            to: z.union([z.enum(['auto', 'bag']), axisNumber]),
            delta: z.boolean(),
          })
          .strict(),
      )
      .max(MAX_PROGRESSION_GRAPHS)
      .nullable(),
    mapView: z
      .object({
        map: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
        kinds: z
          .array(z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/))
          .max(MAX_MAP_KINDS)
          .refine((kinds) => new Set(kinds).size === kinds.length, 'Each kind once'),
        hideFound: z.boolean(),
        hideFoundIn: z
          .array(z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/))
          .max(MAX_MAP_HIDE_FOUND)
          .refine((ids) => new Set(ids).size === ids.length, 'Each category once')
          .optional(),
        trackIn: z
          .array(z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/))
          .max(MAX_MAP_TRACK)
          .refine((ids) => new Set(ids).size === ids.length, 'Each category once')
          .optional(),
        areas: z
          .array(z.number().int().positive())
          .max(MAX_MAP_AREAS)
          .refine((areas) => new Set(areas).size === areas.length, 'Each area once')
          .optional(),
        v: z.number().int().min(0).max(1000).optional(),
      })
      .strict()
      .nullable(),
    mapMarkersSeen: z.number().int().min(0).max(1000),
    mapShare: z.boolean(),
  })
  .partial()
  .strict()

export const accountSettingsPatch = z
  .object({
    materialsGraph: z
      .object({
        selectedKeys: z.array(z.string().max(100)).max(100),
        groupBy: z.enum(['hour', 'day', 'month', 'year']),
        limit: z.number().int().min(1).max(10_000),
      })
      .partial()
      .strict(),
    traveler: z.enum(['F', 'M']),
    ar: z.number().int().min(1).max(60).nullable(),
    wl: z.number().int().min(0).max(9).nullable(),
    planner: z
      .object({
        azoth: z.boolean(),
        passives: z.boolean(),
        refreshes: z.number().int().min(0).max(6),
        /** The resin tracker's quick buttons (−40, +60): amounts to add, none zero. */
        resinSteps: z
          .array(
            z
              .number()
              .int()
              .min(-200)
              .max(200)
              .refine((n) => n !== 0, 'Not zero'),
          )
          .max(4),
        /** The resin tracker's "when resin reaches" amounts (40, 200). */
        resinMarks: z.array(z.number().int().min(1).max(200)).max(12),
        crafting: z.boolean(),
        gems: z.boolean(),
        solvent: z.boolean(),
      })
      .partial()
      .strict(),
    /**
     * Original Resin set by hand (the resin tracker): `value` at `at` (ms),
     * regenerating from then. A capture read after `at` replaces it; null:
     * none.
     */
    resin: z
      .object({
        value: z.number().int().min(0).max(2_000),
        at: z.number().int().min(0).max(8_640_000_000_000_000),
      })
      .strict()
      .nullable(),
    /** Characters pinned first on the Characters page: the whole list, each key once. */
    favoriteCharacters: z
      .array(goodKeySchema)
      .max(MAX_FAVORITE_CHARACTERS)
      .refine((keys) => new Set(keys).size === keys.length, 'Each key once'),
    /**
     * Ignored: live sync is always on, the capture app decides whether to
     * send changes. Accepted so cached builds that still send it get no 400.
     */
    liveSync: z.boolean(),
  })
  .partial()
  .strict()

// ------------------------------------------------------------ progress

const achievementIds = z.array(z.number().int().positive()).max(5000)

/**
 * Achievements marked done by hand (captured ones come from snapshots).
 * Ids are the game's achievement ids, the same as `gi_achievements`.
 */
export const achievementMarksPatch = z
  .object({ done: achievementIds.default([]), undone: achievementIds.default([]) })
  .refine((body) => body.done.length + body.undone.length > 0, { message: 'Nothing to change' })

const anecdoteIds = z.array(z.number().int().min(100_000).max(199_999)).max(2000)

/**
 * Anecdotes marked done by hand (captured ones come from snapshots). Ids are
 * the game's anecdote ids, the same as `gi_anecdotes`; a checklist marks a
 * variant's base.
 */
export const anecdoteMarksPatch = z
  .object({ done: anecdoteIds.default([]), undone: anecdoteIds.default([]) })
  .refine((body) => body.done.length + body.undone.length > 0, { message: 'Nothing to change' })

const questIds = z.array(z.number().int().min(1).max(99_999_999)).max(5000)

/**
 * Quests marked done by hand (captured ones come from snapshots): MainQuest
 * ids, as `gi_collections.quests` sends them.
 */
export const questMarksPatch = z
  .object({ done: questIds.default([]), undone: questIds.default([]) })
  .refine((body) => body.done.length + body.undone.length > 0, { message: 'Nothing to change' })

const markNumbers = z
  .array(z.number().int().min(1).max(MAP_MARK_LIMITS.maxNumber))
  .max(MAP_MARK_LIMITS.perRequest)

/**
 * Map markers marked found by hand on one scene (map-marks.ts): marker
 * numbers (`n`, not public ids), only their range checked (the server has
 * no marker list). `add` is applied before `remove`.
 */
export const mapMarksPatch = z
  .object({
    scene: z.number().int().min(0).max(99_999),
    add: markNumbers.default([]),
    remove: markNumbers.default([]),
  })
  .refine((body) => body.add.length + body.remove.length > 0, { message: 'Nothing to change' })
  .refine((body) => body.add.length + body.remove.length <= MAP_MARK_LIMITS.perRequest, {
    message: `At most ${MAP_MARK_LIMITS.perRequest} marker numbers a request`,
  })

/** Marks one HoYoLAB import sends (the browser refuses more before sending). */
export const MAP_IMPORT_MAX_POINTS = 20_000

/**
 * A player's own marks from HoYoLAB's map (`source` 'h'): (map id, point id)
 * pairs, translated to our marker numbers by the server's private table.
 */
export const mapMarksImport = z.object({
  source: z.literal('h'),
  points: z
    .array(
      z.tuple([z.number().int().min(1).max(9_999), z.number().int().min(1).max(2_147_483_647)]),
    )
    .min(1)
    .max(MAP_IMPORT_MAX_POINTS),
})

/**
 * `POST /api/accounts/:id/map-marks/import`: pairs found in the table
 * (`matched`), not in it (`unknown`), found but marked already
 * (`alreadyMarked`, distinct marker numbers), and the marks added per scene.
 * `failed`: scenes another change kept moving, so nothing was written there
 * (try again); absent when every scene was saved.
 */
export interface MapMarksImportResponse {
  matched: number
  unknown: number
  alreadyMarked: number
  scenes: Record<string, number>
  failed?: number[]
}

const chestId = z.number().int().max(2_147_483_647)

/**
 * A hand change to one chest of the account's chest store (chests.ts): opened
 * now, or back to seen. The chest must be in the store already.
 */
export const mapChestsPatch = z
  .object({
    scene: chestId.min(0),
    group: chestId.min(1),
    config: chestId.min(1),
    opened: z.boolean(),
  })
  .strict()

/**
 * A hand change of world objects of the account's object store
 * (map-objects.ts): "Mark found" on a marker that objects Capture saw not
 * done kept unmarked, or on a pin of an object players' Capture saw (made by
 * hand when the store does not have it and the shared list does); `found`
 * false (from 1.21.20) takes a hand mark back. Objects it cannot change are
 * skipped.
 */
export const mapObjectsPatch = z
  .object({
    scene: chestId.min(0),
    objects: z
      .array(z.tuple([chestId.min(1), chestId.min(1)]))
      .min(1)
      .max(64),
    found: z.boolean().optional(),
  })
  .strict()

/**
 * `POST /api/map/reports` (map-reports.ts): a point the reporter's map
 * showed wrong, with where it sat and what the card said. The point id must
 * be of its source's id space (`isReportPointId`); `note` is checked again
 * after trimming, `context` by its size as JSON.
 */
export const mapReportPost = z
  .object({
    accountId: z.number().int().min(1).max(2_147_483_647).nullable().default(null),
    scene: chestId.min(0),
    pointId: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    source: z.enum(MAP_REPORT_SOURCES),
    kind: z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,39}$/i),
    x: z.number().finite().min(-1e7).max(1e7),
    z: z.number().finite().min(-1e7).max(1e7),
    floor: z.number().int().min(-2_147_483_648).max(2_147_483_647).nullable().default(null),
    reason: z.enum(MAP_REPORT_REASONS),
    note: z
      .string()
      .max(MAP_REPORT_LIMITS.note * 4)
      .default(''),
    context: z
      .object({
        name: z.string().max(120).optional(),
        map: z
          .string()
          .regex(/^[a-z][a-z0-9-]{0,39}$/)
          .optional(),
        shown: z.enum(['found', 'not_found', 'unknown', 'unlocked', 'locked']).optional(),
        from: z.enum(MAP_REPORT_STATUS_FROM).optional(),
        key: z
          .string()
          .regex(/^\d{1,10}:\d{1,10}$/)
          .optional(),
        rev: z.string().max(40).optional(),
        app: z.string().max(40).optional(),
      })
      .strict()
      .default({}),
  })
  .strict()
  .refine((body) => isReportPointId(body.source, body.pointId), {
    message: "The point id is not of the source's kind",
    path: ['pointId'],
  })
  .refine(
    (body) =>
      new TextEncoder().encode(JSON.stringify(body.context)).length <= MAP_REPORT_LIMITS.context,
    {
      message: `The context is at most ${MAP_REPORT_LIMITS.context} bytes`,
      path: ['context'],
    },
  )

const talentLevel = z.number().int().min(1).max(10)

/** Free text on a goal (plain text, shown as is). */
const goalNote = z.string().max(1000)

/**
 * Where a goal sits in the planner's order: materials go to lower numbers
 * first (a goal is ready when the bag covers it after the ones above);
 * unset goals come last.
 */
const goalPriority = z.number().int().min(0).max(100_000)

/** Artifact slots in GOOD's order (`slotKey`). */
export const ARTIFACT_SLOT_KEYS = ['flower', 'plume', 'sands', 'goblet', 'circlet'] as const

/** A GOOD stat key ("atk_", "enerRech_", "pyro_dmg_"). */
const statKeySchema = z.string().regex(/^[A-Za-z_]{1,32}$/, 'Not a stat key')
const mainStats = z.array(statKeySchema).max(16)
/** Ticked by hand: true done, false not done (over the capture); absent: the capture says. */
const handTick = z.boolean().optional()

/**
 * Artifact goal of a character (Seelie's Artifacts tab): sets wanted (any of
 * them), main stats wanted per slot (any of them), and ticks by hand. The
 * capture ticks a slot by itself (see the planner's artifact-goals.ts).
 */
export const artifactGoal = z.object({
  sets: z.array(z.object({ key: goodKeySchema, done: handTick })).max(8),
  sands: mainStats.optional(),
  goblet: mainStats.optional(),
  circlet: mainStats.optional(),
  slots: z
    .object({
      flower: handTick,
      plume: handTick,
      sands: handTick,
      goblet: handTick,
      circlet: handTick,
    })
    .optional(),
})

/** Planner goal for a character. Levels stop at 90 until the 95/100 costs are in game-data. */

export const characterTarget = z.object({
  level: z.number().int().min(1).max(90),
  ascension: z.number().int().min(0).max(6),
  talents: z.object({ auto: talentLevel, skill: talentLevel, burst: talentLevel }),
  /** Inactive goals are kept but left out of the totals. */
  active: z.boolean().default(true),
  note: goalNote.optional(),
  favorite: z.boolean().optional(),
  priority: goalPriority.optional(),
  /**
   * Constellation set by hand (for the C3/C5 talent levels the game shows);
   * the capture's counts where it is higher.
   */
  constellation: z.number().int().min(0).max(6).optional(),
  /** Sets and main stats to farm (no material cost). */
  artifacts: artifactGoal.optional(),
  /**
   * Made by the Custom preset (goal = now) and not set yet: listed with the
   * goals to do ("Set a goal"), not as done, until a goal part is set.
   */
  unset: z.literal(true).optional(),
})

export const ELEMENT_KEYS = ['Anemo', 'Geo', 'Electro', 'Dendro', 'Hydro', 'Pyro', 'Cryo'] as const
export const WEAPON_TYPE_KEYS = ['sword', 'claymore', 'polearm', 'catalyst', 'bow'] as const

/**
 * A custom character's or weapon's picture: an https address the browser
 * shows as an image (never fetched by the server, never in a share card's
 * PNG unless that host allows it).
 */
export const customImage = z
  .string()
  .trim()
  .max(500)
  .url()
  .refine((url) => url.startsWith('https://'), { message: 'Not an https address' })

/**
 * A weapon the game data doesn't have yet: what the planner needs to cost
 * it (every weapon of a rarity levels and ascends with the same counts).
 * Materials are GOOD keys of a family's lowest tier; one not set yet is left
 * out of the cost.
 */
export const customWeapon = z.object({
  name: z.string().trim().min(1).max(40),
  rarity: z.union([z.literal(3), z.literal(4), z.literal(5)]),
  type: z.enum(WEAPON_TYPE_KEYS),
  /** Weapon ascension material family (the domain's). */
  ascension: goodKeySchema.optional(),
  /** Elite enemy drop family. */
  elite: goodKeySchema.optional(),
  /** Common enemy drop family. */
  common: goodKeySchema.optional(),
  image: customImage.optional(),
})

/** Planner goal for a weapon (several may be the same weapon: each has its own id). */
export const weaponTarget = z.object({
  level: z.number().int().min(1).max(90),
  ascension: z.number().int().min(0).max(6),
  refinement: z.number().int().min(1).max(5),
  active: z.boolean().default(true),
  note: goalNote.optional(),
  /** A weapon goal on its own card (no character goal holds it); see `goalPriority`. */
  priority: goalPriority.optional(),
  /** A custom weapon (the goal's key is its own id, lowercase first): what it is. */
  custom: customWeapon.optional(),
})

/**
 * A weapon goal's own id, made by the client (`[a-z0-9]`, 6-32): two goals
 * can be the same weapon for the same character. Migration 0012 gave the
 * goals stored before it one.
 */
export const plannerGoalIdSchema = z.string().regex(/^[a-z0-9]{6,32}$/, 'Not a goal id')

/** A custom character's id: lowercase first, so never a GOOD key. */
export const customKeySchema = z.string().regex(/^[a-z][a-z0-9]{5,31}$/, 'Not a custom id')

/**
 * A character the game data doesn't have yet (unreleased, or newer than
 * this build): what the planner needs to cost it. Materials are GOOD keys
 * (a family by its lowest tier); one not set yet is left out of the cost.
 */
export const customCharacter = z.object({
  name: z.string().trim().min(1).max(40),
  rarity: z.union([z.literal(4), z.literal(5)]),
  element: z.enum(ELEMENT_KEYS),
  weapon: z.enum(WEAPON_TYPE_KEYS),
  /** Talent book family. */
  book: goodKeySchema.optional(),
  /** Common enemy drop family (ascension and talents). */
  common: goodKeySchema.optional(),
  /** Normal boss drop. */
  boss: goodKeySchema.optional(),
  /** Local specialty. */
  local: goodKeySchema.optional(),
  /** Weekly boss drop. */
  weekly: goodKeySchema.optional(),
  image: customImage.optional(),
  /** The goal card's background (a namecard), an https address like `image`. */
  banner: customImage.optional(),
})

/** Planner goal for a custom character: a character goal plus what it is. */
export const customTarget = characterTarget.extend({ custom: customCharacter })

/**
 * A preset file of custom characters and weapons, to copy, paste or share
 * as a file: `{"format": "teyvatme-preset", "version": 1, ...}`. A
 * character may name its signature weapon by its place in `weapons`.
 */
export const customPreset = z.object({
  format: z.literal('teyvatme-preset'),
  version: z.literal(1),
  characters: z
    .array(customCharacter.extend({ signature: z.number().int().min(0).max(49).optional() }))
    .max(50)
    .default([]),
  weapons: z.array(customWeapon).max(50).default([]),
})

/** Extra need for one material on top of every goal (Seelie's custom items). */
export const itemTarget = z.object({
  count: z.number().int().min(1).max(1_000_000_000),
  active: z.boolean().default(true),
  note: goalNote.optional(),
})

/** Character key (or custom id) a weapon goal is for, '' for a spare one. */
const weaponOwner = goodKeySchema.or(z.literal(''))

/**
 * A weapon goal by its `id`; without one (apps from before 0012), every goal
 * with that weapon and owner.
 */
const targetRef = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('character'), key: goodKeySchema }),
  z.object({ kind: z.literal('item'), key: goodKeySchema }),
  z.object({
    kind: z.literal('weapon'),
    key: goodKeySchema,
    owner: weaponOwner,
    id: plannerGoalIdSchema.optional(),
  }),
  z.object({ kind: z.literal('custom'), key: customKeySchema }),
])

/**
 * A goal to write. A weapon goal with an `id` is that goal (made, or its
 * weapon, owner and target changed); without one (apps from before 0012),
 * the first goal with that weapon and owner, else a new one.
 */
export const plannerTargetInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('character'), key: goodKeySchema, target: characterTarget }),
  z.object({ kind: z.literal('item'), key: goodKeySchema, target: itemTarget }),
  z.object({
    kind: z.literal('weapon'),
    key: goodKeySchema,
    owner: weaponOwner,
    id: plannerGoalIdSchema.optional(),
    target: weaponTarget,
  }),
  z.object({ kind: z.literal('custom'), key: customKeySchema, target: customTarget }),
])

/** Upserts and removals in one request (a Seelie import sends a few hundred). */
export const plannerTargetsPatch = z
  .object({
    upsert: z.array(plannerTargetInput).max(1000).default([]),
    remove: z.array(targetRef).max(1000).default([]),
  })
  .refine((body) => body.upsert.length + body.remove.length > 0, { message: 'Nothing to change' })

// ------------------------------------------------------- planner state

const MAX_COUNT = 1_000_000_000

/**
 * A hand edit of one material's count, on top of the newest capture:
 * - `set`: the count is this (`add` on top, usually 0);
 * - `set: null`: back to the capture's count (plus `add`; nothing left drops the edit);
 * - `add` alone: add to whatever the count is now (a Done takes materials away).
 */
export const inventoryChange = z
  .object({
    key: goodKeySchema,
    set: z.number().int().min(0).max(MAX_COUNT).nullable().optional(),
    add: z.number().int().min(-MAX_COUNT).max(MAX_COUNT).optional(),
  })
  .refine((c) => c.set !== undefined || c.add !== undefined, { message: 'Nothing to change' })

/** A character's level, ascension and (base) talents, set by hand. */
export const characterCurrent = z.object({
  level: z.number().int().min(1).max(90),
  ascension: z.number().int().min(0).max(6),
  talents: z.object({ auto: talentLevel, skill: talentLevel, burst: talentLevel }),
})

/** A weapon's level, ascension and refinement, set by hand. */
export const weaponCurrent = z.object({
  level: z.number().int().min(1).max(90),
  ascension: z.number().int().min(0).max(6),
  refinement: z.number().int().min(1).max(5),
})

/** A goal's current state set by hand (null: the capture's again). */
export const currentOverride = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('character'),
    key: goodKeySchema,
    current: characterCurrent.nullable(),
  }),
  z.object({
    kind: z.literal('weapon'),
    key: goodKeySchema,
    owner: weaponOwner,
    /** The goal; without one, every goal with that weapon and owner (apps from before 0012). */
    id: plannerGoalIdSchema.optional(),
    current: weaponCurrent.nullable(),
  }),
  z.object({
    kind: z.literal('custom'),
    key: customKeySchema,
    current: characterCurrent.nullable(),
  }),
])

/**
 * Hand edits on top of the newest capture, in one request (a Done sends both
 * kinds). `base` is the capture the edits were made against: its
 * `lastSeenAt`, 0 without one. When the account's newest capture is another
 * one by now, nothing is written and the answer is a 409 (`capture_changed`).
 * Every write also drops the material edits a newer capture has replaced;
 * `prune` asks for just that. `bagBase` is the `lastSeenAt` of the capture
 * the bag comes from when the newest one left materials out (Capture's
 * `gi_off`, issue 12): edits made at or after it still count and are kept
 * (absent: `base`; more than `base` counts as `base`).
 */
export const plannerStatePatch = z
  .object({
    base: z.number().int().min(0),
    bagBase: z.number().int().min(0).optional(),
    inventory: z.array(inventoryChange).max(1000).default([]),
    current: z.array(currentOverride).max(1000).default([]),
    prune: z.boolean().optional(),
  })
  .refine((body) => body.inventory.length + body.current.length > 0 || body.prune === true, {
    message: 'Nothing to change',
  })
  .refine((body) => new Set(body.inventory.map((c) => c.key)).size === body.inventory.length, {
    message: 'One change per material',
    path: ['inventory'],
  })

// ------------------------------------------------------- planner tasks

/**
 * A built-in task's id: one whose reset the planner knows (daily
 * commissions, the Spiral Abyss…; see the planner's tasks.ts). Ids are never
 * reused; an app that doesn't know one leaves it alone.
 */
export const builtinTaskIdSchema = z.string().regex(/^[a-z][a-z0-9-]{1,31}$/, 'Not a task id')

/** A game day, `YYYY-MM-DD`: the day that starts at 04:00 server time. */
export const gameDaySchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Not a day')

/**
 * How a custom task comes back: `original` keeps the rhythm of the day it
 * started on; `completed` counts from the day it was done.
 */
export const TASK_MODES = ['original', 'completed'] as const

/** A task the player made (Seelie's custom tasks): name, every N days, notes. */
export const customTask = z.object({
  name: z.string().trim().min(1).max(80),
  every: z.number().int().min(1).max(30),
  mode: z.enum(TASK_MODES),
  note: goalNote.optional(),
})

/**
 * A task's state, written whole. A built-in one rests until `next` (ms: a
 * Done moves it to the next reset, a snooze to a later day; absent or past:
 * due) and can be turned off (`hidden`). A custom one is due on the game day
 * `due` (a Done moves it on); `position` orders them.
 */
export const plannerTaskInput = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('builtin'),
    id: builtinTaskIdSchema,
    next: z.number().int().min(0).max(8_640_000_000_000_000).nullable().optional(),
    hidden: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('custom'),
    id: plannerGoalIdSchema,
    task: customTask,
    due: gameDaySchema,
    position: z.number().int().min(0).max(100_000).optional(),
  }),
])

const taskRef = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('builtin'), id: builtinTaskIdSchema }),
  z.object({ kind: z.literal('custom'), id: plannerGoalIdSchema }),
])

/** Upserts and removals in one request (`remove` first); a Seelie import sends a few dozen. */
export const plannerTasksPatch = z
  .object({
    upsert: z.array(plannerTaskInput).max(500).default([]),
    remove: z.array(taskRef).max(500).default([]),
  })
  .refine((body) => body.upsert.length + body.remove.length > 0, { message: 'Nothing to change' })

// ------------------------------------------------------------------ responses

export interface ApiError {
  error: { code: string; message: string; issues?: { path: string; message: string }[] }
}

export interface MeResponse {
  id: number
  username: string
  email: string | null
  emailVerified: boolean
  settings: UserSettings
  /** Whether the user has an Irminsul key for all their accounts (the key itself is shown once). */
  hasImportKey: boolean
  /**
   * Whether this server can send email (confirmation and reset links). False
   * until the Worker has its `EMAIL` binding, and while `emailFeatures` is off.
   */
  emailEnabled: boolean
  /**
   * Whether the email features are on (Worker var `EMAIL_FEATURES` = "1"):
   * adding or changing an email, confirming it, "forgot password". Off, an
   * existing email still signs in and can be removed; admin reset links work.
   */
  emailFeatures: boolean
  /** False for an account made with Discord or Google: it signs in with those until it sets one. */
  hasPassword: boolean
  /**
   * Staff permission nodes from the user's roles (`*`: all of them); empty
   * for everyone else. The app hides what it can't use; the Worker checks
   * every staff request again.
   */
  permissions: string[]
}

/**
 * `GET /api/auth/oauth/providers`: the sign-in options this server has, for
 * the signed-out pages: its providers, whether the email features are on
 * (`MeResponse.emailFeatures`), the human check's site key (null while
 * it is off): sign-up, sign-in and the OAuth sign-up then send a
 * `turnstile` token; and who may sign up (the staff switch).
 */
export interface OAuthProvidersResponse {
  providers: OAuthProvider[]
  emailFeatures: boolean
  turnstileSiteKey: string | null
  signups: SignupMode
  /** Passkeys work on this host (teyvat.me and localhost only; absent from older Workers). */
  passkeys?: boolean
}

/** `POST /api/auth/oauth/:provider/start`: where to send the browser. */
export interface OAuthStartResponse {
  url: string
}

/**
 * `GET /api/auth/oauth/pending`: the provider account that signed in without
 * a linked user (held in a short-lived cookie, never in a URL).
 */
export interface OAuthPendingResponse {
  provider: OAuthProvider
  displayName: string | null
  email: string | null
  emailVerified: boolean
  /** A free username made from the provider's name, to start the form with. */
  username: string
  /** Where the sign-in was going (an app path), to continue there once signed in. */
  next?: string | null
}

/**
 * Why the pending identity could not be linked when signing in to link it:
 * gone (the cookie ran out), `taken` (linked to another user meanwhile) or
 * `already` (this user has another account of that provider linked).
 */
export type OAuthLinkProblem = 'expired' | 'taken' | 'already'

/** `POST /api/auth/oauth/pending/login`: signed in, and linked unless `problem`. */
export interface OAuthLinkLoginResponse {
  me: MeResponse
  linked: OAuthProvider | null
  problem: OAuthLinkProblem | null
}

export interface IdentityResponse {
  provider: OAuthProvider
  displayName: string | null
  email: string | null
  emailVerified: boolean
  avatarUrl: string | null
  createdAt: number
  /** Last sign-in with it; null: linked from Settings, never used yet. */
  lastUsedAt: number | null
}

/** `GET /api/auth/identities`: enabled providers and the user's linked accounts. */
export interface IdentitiesResponse {
  providers: OAuthProvider[]
  identities: IdentityResponse[]
}

/**
 * How a session signed in: a password, Discord or Google, a reset link,
 * `legacy` (signed in before sessions were listed; how is not known), or
 * `irminsul` (the desktop app, signed in through /link; Bearer tokens, no
 * cookies), or `passkey`.
 */
export const SESSION_METHODS = [
  'password',
  'discord',
  'google',
  'reset',
  'legacy',
  'irminsul',
  'passkey',
] as const
export type SessionMethod = (typeof SESSION_METHODS)[number]

/**
 * A signed-in device, as `GET /api/auth/sessions` lists them (newest
 * activity first). `ip`, `country` (ISO 3166 alpha-2) and `city` are where it
 * was last seen; the place is unknown (null) off Cloudflare.
 */
export interface SessionResponse {
  id: number
  /** This device: the session the request came with. */
  current: boolean
  method: SessionMethod
  userAgent: string | null
  ip: string | null
  country: string | null
  city: string | null
  createdAt: number
  lastSeenAt: number
  /** An irminsul session's PC name (null for a browser). */
  deviceName?: string | null
  /** Where an irminsul session's uploads go (null for a browser). */
  upload?: SessionUpload | null
  /** What the device is alerted about (null: never set; docs/plans/capture-link.md). */
  alerts?: DeviceAlerts | null
  /** A browser with a push subscription (it can get alerts). */
  push?: boolean
}

/**
 * `?oauth_error=` codes a provider round trip comes back with (to /login, or
 * to Settings when linking): `unavailable` (provider off), `state` (no or a
 * wrong state: started in another browser, or reloaded), `expired` (over 10
 * minutes), `denied` (cancelled at the provider), `failed` (the provider's
 * answer was refused), `session` (signed out or another user while linking),
 * `taken` (linked to another user), `already` (another account of that
 * provider is linked here), `rate_limited`, `suspended` (the user it signs in
 * to is suspended).
 */
export const OAUTH_ERROR_CODES = [
  'unavailable',
  'state',
  'expired',
  'denied',
  'failed',
  'session',
  'taken',
  'already',
  'rate_limited',
  'suspended',
] as const
export type OAuthErrorCode = (typeof OAUTH_ERROR_CODES)[number]

/** `POST /api/auth/verify-email`: the address now confirmed. */
export interface VerifyEmailResponse {
  email: string
}

/** `POST /api/auth/reset-password/check`: whose password the link resets. */
export interface ResetLinkResponse {
  username: string
}

/**
 * Why a one-time link was refused (the `error.code`): never issued or
 * malformed, past its time, or already used (or replaced by a newer reset).
 * A confirmation link also fails with `email_changed` once the account's
 * email is another address.
 */
export const LINK_ERROR_CODES = ['token_invalid', 'token_expired', 'token_used'] as const

export interface AccountResponse {
  id: number
  name: string | null
  uid: string | null
  server: GenshinServer | null
  createdAt: number
  dataVersion: number
  snapshotCount: number
  rawBytes: number
  storedBytes: number
  latest: {
    id: number
    takenAt: number
    lastSeenAt: number
    summary: SnapshotSummary
    /**
     * Present only when this capture left a build section out (Teyvat.me
     * Capture's gi_off, issue 12): `summary` with that section's figures from
     * the newest earlier capture that shared it (0 when none did), as the
     * account's pages show "now".
     */
    sharedSummary?: SnapshotSummary
    /**
     * The upload switches that were off for this capture (its `gi_off`, as
     * SnapshotResponse.off), present only when not empty: what the public
     * API's account answer names as not shared.
     */
    off?: string[]
    /**
     * Present only when this capture left the Materials out and the capture
     * its bag is read from (the newest earlier one that shared them) had
     * switches off: that capture's `off`. A bag count either list covers is
     * not shared now (notSharedBagKeys in off.ts): the site search reads it
     * here, with no request of its own. Not part of the public API.
     */
    bagOff?: string[]
    /** The GOOD file's `source` ("Irminsul": Teyvat.me Capture or irminsul); absent before 2026-10-28. */
    source?: string
  } | null
  /**
   * Always true now: live sync is on for every account and the capture app
   * decides whether to send changes. Kept for builds that still read it.
   */
  liveSync?: boolean
  /** What this user may do here (account sharing); absent in answers from before it = owner. */
  access?: AccountAccess
  /** The owner's username, on accounts shared with this user. */
  owner?: string
  /**
   * The newest time (ms) a part was removed from this account's history
   * (issue 12); absent when none was. A removal rewrites stored snapshots in
   * place, so caches of history kept on a device key on it too.
   */
  partsRemovedAt?: number
}

/** A shared account's member role (docs/plans/account-sharing.md). */
export type AccountRole = 'viewer' | 'editor'
/** The owner, or a member's role. */
export type AccountAccess = 'owner' | AccountRole

export const ACCOUNT_ROLES = ['viewer', 'editor'] as const
/** Members an account may have (pending invites included). */
export const ACCOUNT_MEMBER_LIMIT = 8

/** `POST /api/accounts/:id/members`: invite by exact username. */
export const accountInvite = z.object({
  username: z.string().trim().min(1).max(64),
  role: z.enum(ACCOUNT_ROLES),
})
/** `PATCH /api/accounts/:id/members/:userId`. */
export const accountMemberPatch = z.object({ role: z.enum(ACCOUNT_ROLES) })

/** One person who can see an account: the owner first, then members and invites. */
export interface AccountMemberResponse {
  userId: number
  username: string
  access: AccountAccess
  /** When the invite was made (the account's creation for the owner). */
  createdAt: number
  /** Null: invited, not accepted yet. */
  acceptedAt: number | null
}

/** An invite waiting for this user (`GET /api/invitations`, and in the bootstrap). */
export interface InvitationResponse {
  accountId: number
  accountName: string | null
  uid: string | null
  owner: string
  role: AccountRole
  invitedAt: number
}

export interface AccountCreatedResponse {
  account: AccountResponse
  /** Shown once; only its hash is stored. */
  importKey: string
}

export interface SnapshotResponse {
  id: number
  takenAt: number
  lastSeenAt: number
  createdAt: number
  source: string
  rawSize: number
  storedSize: number
  summary: SnapshotSummary
  /** irminsul's `gi_capture` (why it took the snapshot, its play session); live sync. */
  capture?: GiCapture
  /**
   * Teyvat.me Capture's `gi_off`: its upload switches that were off ([] =
   * everything shared); absent for older builds and other uploads.
   */
  off?: string[]
}

export interface ImportResponse {
  status: 'created' | 'unchanged'
  snapshotId: number
  takenAt: number
  rawSize: number
  storedSize: number
  /** Present only when there is something to say; the import itself went through. */
  warnings?: ImportWarning[]
  /**
   * Where an import key's upload went (`import-by-key` only). With a user key
   * that is the account with the capture's UID, `created` when this upload
   * made it.
   */
  account?: ImportedAccount
  /** The snapshot's content key, base 36 (irminsul names a journal's base by it). */
  contentKey?: string
  /**
   * Live sync is on for the account and its journal now follows this
   * snapshot: irminsul sends batches for `base` from seq 1
   * (docs/plans/live-sync.md §13). Absent: snapshots only.
   */
  live?: ImportLive
  /** What the snapshot routes take (import-by-key and /irminsul/import). */
  upload?: UploadSupport
}

export interface ImportLive {
  base: string
  /** A tracker tab of the user's is open now. */
  watching: boolean
}

export interface ImportedAccount {
  id: number
  name: string | null
  uid: string | null
  created: boolean
}

/**
 * What the live socket (`GET /api/live`) sends when the user's accounts
 * change, so open pages update without a reload:
 * - `hello`: first, on every connect: each account's id, data version and
 *   names as they are now, so a tab can tell whether it missed anything while
 *   it had no socket (and only then re-read the list); `journals`: the open
 *   live journal of each of the user's own accounts (base key and seq), so a
 *   tab re-reads only a journal that moved.
 * - `live`: an account's live journal moved to `seq` (0: it was reset or
 *   deleted). `batch`, when the batch was small enough, is the batch itself:
 *   a tab holding the journal at `batch.prev` applies it without a read.
 * - `data`: an account's snapshots changed (an import, a capture seen again,
 *   a delete); `dataVersion` is the account's new version, `takenAt` the
 *   capture time for an import.
 * - `accounts`: an account was added, renamed or removed.
 * - `planner`: an account's planner goals, hand edits or settings changed
 *   (favourite characters and anecdote marks included); `tab` is the tab
 *   that sent the change (`x-gdt-tab`), which already has it.
 * - `wishes`: an account's wish history changed (an import added pulls, or
 *   it was deleted); `tab` as for `planner`.
 * - `map`: an account's chests or world objects on the map changed (a live
 *   send, `POST /api/irminsul/chests`, or an upload's `gi_chests` /
 *   `gi_objects` merge); an open map showing that account re-reads them.
 *   Old pages ignore it.
 * Events only say that something changed; the app re-reads the account list
 * (or, for `planner`, an open Planner re-reads its goals and edits, the
 * Characters page its favourites and the Anecdotes page its marks; for
 * `wishes`, an open Wish History page re-reads the history).
 * Every event may carry `d1` / `d1l`: the D1 bookmarks (main / live database)
 * of the write it reports, which the page sends with its next reads so a
 * replica that already has that write answers them.
 */
export type LiveEvent = (
  | { type: 'hello'; accounts: LiveAccount[]; journals?: LiveJournalMark[] }
  | { type: 'data'; accountId: number; dataVersion: number | null; takenAt?: number }
  | { type: 'accounts' }
  | { type: 'planner'; accountId: number; tab?: string }
  | { type: 'wishes'; accountId: number; tab?: string }
  | { type: 'map'; accountId: number }
  | { type: 'live'; accountId: number; seq: number; batch?: LiveBatchPush }
  | ({ type: 'presence'; accountId: number } & PresenceResponseForAccount)
) & { d1?: string; d1l?: string }

/**
 * `POST /api/irminsul/chests` (gi-chests contract, addition 2; gi-objects
 * contract v1): `stored` = the chest entries the reader accepted (a bad list
 * is dropped, never the request) plus the world objects kept. A bad
 * `gi_objects` list is dropped too (the chests still merge) and named in
 * `warnings` as `invalid_objects`; `warnings` is absent when there is none.
 */
export interface LiveChestsResponse {
  stored: number
  warnings?: string[]
}

/** `POST /api/irminsul/changes` (live sync, docs/plans/live-sync.md §13). */
export type LiveChangesResponse =
  | { ok: true; seq: number; collapse: boolean; watching: boolean }
  | { ok: true; duplicate: true; seq: number }
  | { ok: false; live: false }

/**
 * `GET /api/accounts/:id/live`: the account's open journal. `open` is false
 * when there is none (or live sync is off); the browser also ignores one
 * whose base is not its newest snapshot.
 */
export interface LiveJournalResponse {
  open: boolean
  base?: { snapshotId: number; contentKey: string; takenAt: number }
  /** The base snapshot's `gi_capture.session` ('' when it had none). */
  session?: string
  seq?: number
  /** Unix ms of the last batch (server clock). */
  updatedAt?: number
  /** The chart figures now. */
  figures?: SnapshotSummary
  /** Every change since the base, merged (the last value of each path). */
  changes?: DeltaChange[]
  /** The base items the changes touch: [kind, guid, fingerprint] (bindItemGuids). */
  items?: ['artifacts' | 'weapons', string, number][]
  /** Bytes the journal keeps. */
  bytes?: number
  /** Unix ms (server clock) when a batch marked `end` closed the session; absent while open. */
  endedAt?: number
}

/** `GET /api/accounts/:id/points`: chart points per UTC day, decoded. */
export interface LivePointsResponse {
  points: { at: number; figures: SnapshotSummary }[]
}

/**
 * The close code of a live socket whose session was ended (that device was
 * signed out, or every device): the page checks its session with a refresh
 * and reconnects only if that works.
 */
export const LIVE_SESSION_ENDED_CLOSE = 4003

/** Where an account's open live journal stands (the live `hello`). */
export interface LiveJournalMark {
  id: number
  /** The journal's base: the base snapshot's content key. */
  base: string
  seq: number
}

/**
 * One live batch as the journal took it (the live `live` event): applied to
 * the journal at `prev` it gives the journal at the event's `seq`, as
 * `GET /api/accounts/:id/live` would answer it.
 */
export interface LiveBatchPush {
  /** The journal's base key (LiveJournalResponse `base.contentKey`). */
  base: string
  prev: number
  /** The batch's changes, merged onto the journal's with `mergeChanges`. */
  changes: DeltaChange[]
  /** Base items the batch touches (`items` of the journal response), added to it. */
  items: ['artifacts' | 'weapons', string, number][]
  figures: SnapshotSummary
  updatedAt: number
  bytes: number
  /** The batch was marked `end` (LiveJournalResponse `endedAt`); absent otherwise. */
  endedAt?: number
}

/** An account as the live `hello` describes it. */
export interface LiveAccount {
  id: number
  dataVersion: number
  name: string | null
  uid: string | null
  server: GenshinServer | null
}

/**
 * `uid_mismatch`: the file's UID (`gi_player.uid`, else GGScanner's
 * `metadata.uid`) is not the account's UID (the capture may be another
 * account's). Stored anyway, as asked.
 */
export interface ImportWarning {
  /** `uid_changed`: an upload to a picked account gave it the capture's UID. */
  code: 'uid_mismatch' | 'uid_changed'
  message: string
}

/**
 * An account key names its account. A user key (`scope: "user"`) uploads to
 * every account of the user, so it names none: `accountId`, `uid` and
 * `server` are null and `dashboardUrl` is the account list.
 */
export interface VerifyKeyResponse {
  accountId: number | null
  accountName: string | null
  uid: string | null
  server: GenshinServer | null
  /** This account's page in the web app; irminsul's "Open dashboard" button opens it. */
  dashboardUrl: string
  scope: ImportKeyScope
  upload?: UploadSupport
}

/**
 * What this tracker takes on its snapshot routes beyond the plain multipart
 * file, in `verify-key`, `whoami` and the import answer (docs/plans/
 * lighter-upload.md). Capture can be pointed at any tracker, so it sends
 * nothing of this to one that does not say so; absent = plain only.
 * - `gzip`: the multipart `file` part may be gzip (named `*.gz` or typed
 *   application/gzip).
 * - `finalBatch`: Capture may end a session with a batch marked `end`
 *   instead of a logout snapshot (not answered yet: UPLOAD_SUPPORT).
 * - `liveChests`: `POST /api/irminsul/chests` takes new and changed
 *   `gi_chests` entries between snapshots (gi-chests contract, addition 2);
 *   answered only where the site has its map database.
 * - `liveObjects`: the same route takes `gi_objects` beside (or instead of)
 *   `gi_chests` (gi-objects contract v1); answered where `liveChests` is.
 * - `liveWishes`: `POST /api/wishes/live` takes wishes as they are made
 *   (docs/plans/live-wishes.md).
 */
export interface UploadSupport {
  gzip: true
  finalBatch?: true
  liveChests?: true
  liveObjects?: true
  liveWishes?: true
}

export const UPLOAD_SUPPORT: UploadSupport = { gzip: true, liveWishes: true }

export type ImportKeyScope = 'account' | 'user'

/** A new import key; shown once, only its hash is stored. */
export interface ImportKeyResponse {
  importKey: string
}

export interface AccountSettingsResponse {
  settings: AccountSettings
}

/**
 * GET /api/bootstrap: what the app needs before its first page, in one
 * request (one D1 round trip). `account` is the settings of the account
 * `?account=` named (the page being opened), null when it isn't the user's.
 */
export interface BootstrapResponse {
  me: MeResponse
  accounts: AccountResponse[]
  /** The ETag GET /api/accounts gives the same list (the app revalidates with it). */
  accountsEtag: string
  account: ({ id: number } & AccountSettingsResponse) | null
  /** Invites waiting for this user (account sharing). */
  invitations?: InvitationResponse[]
  /**
   * The user's most recently seen signed-in capture app (Teyvat.me Capture or
   * irminsul): the top bar's Capture button. Null: none signed in.
   */
  capture?: { device: string | null; lastSeenAt: number } | null
}

/** Time travel's view of the hand-set state (progress_history, migration 0038). */
export interface ProgressHistory {
  /** When recording began (ms); null before migration 0038 ran. */
  since: number | null
  recorded: boolean
}

export interface AchievementMarksResponse {
  /** Achievement ids marked done by hand, ascending. */
  done: number[]
  /**
   * With `?at=` (time travel): when recording of hand-set state began, and
   * whether `at` is after it. Before it (`recorded` false) goals are unknown
   * (none are answered) and marks are those last changed by then.
   */
  history?: ProgressHistory
}

export interface AnecdoteMarksResponse {
  /** Anecdote ids marked done by hand, ascending. */
  done: number[]
  /**
   * With `?at=` (time travel): when recording of hand-set state began, and
   * whether `at` is after it. Before it (`recorded` false) goals are unknown
   * (none are answered) and marks are those last changed by then.
   */
  history?: ProgressHistory
}

export interface QuestMarksResponse {
  /** MainQuest ids marked done by hand, ascending. */
  done: number[]
  /**
   * With `?at=` (time travel): when recording of hand-set state began, and
   * whether `at` is after it. Before it (`recorded` false) goals are unknown
   * (none are answered) and marks are those last changed by then.
   */
  history?: ProgressHistory
}

export type CharacterTarget = z.infer<typeof characterTarget>
export type WeaponTarget = z.infer<typeof weaponTarget>
export type ItemTarget = z.infer<typeof itemTarget>
export type CustomCharacter = z.infer<typeof customCharacter>
export type CustomWeapon = z.infer<typeof customWeapon>
export type CustomPreset = z.infer<typeof customPreset>
export type CustomTarget = z.infer<typeof customTarget>
export type ArtifactGoal = z.infer<typeof artifactGoal>
export type ArtifactSlotKey = (typeof ARTIFACT_SLOT_KEYS)[number]

/** Weapon goals carry their own `id`; the others are one per kind and key. */
export type PlannerTarget =
  | { kind: 'character'; key: string; owner: ''; target: CharacterTarget; updatedAt: number }
  | {
      kind: 'weapon'
      id: string
      key: string
      owner: string
      target: WeaponTarget
      updatedAt: number
    }
  | { kind: 'item'; key: string; owner: ''; target: ItemTarget; updatedAt: number }
  | { kind: 'custom'; key: string; owner: ''; target: CustomTarget; updatedAt: number }

export interface PlannerTargetsResponse {
  targets: PlannerTarget[]
  /**
   * With `?at=` (time travel): when recording of hand-set state began, and
   * whether `at` is after it. Before it (`recorded` false) goals are unknown
   * (none are answered) and marks are those last changed by then.
   */
  history?: ProgressHistory
}

export type InventoryChange = z.input<typeof inventoryChange>
export type CharacterCurrent = z.infer<typeof characterCurrent>
export type WeaponCurrent = z.infer<typeof weaponCurrent>

/**
 * One material's hand edit: the count is `set ?? the capture's count`, plus
 * `delta`. It applies while the account's newest capture is the one it was
 * made against (`base`, that capture's `lastSeenAt`, 0 for none) or older;
 * a newer capture replaces it (irminsul is the truth). A newer capture that
 * left materials out (Capture's `gi_off`) brought no bag and replaces none:
 * the edit applies while `base` is at or after the bag's capture.
 */
export interface InventoryAdjustment {
  key: string
  delta: number
  set: number | null
  base: number
  updatedAt: number
}

/** A goal's current state set by hand; it counts until a capture reaches it. */
export type CurrentOverride =
  | { kind: 'character'; key: string; owner: ''; current: CharacterCurrent }
  | { kind: 'weapon'; id: string; key: string; owner: string; current: WeaponCurrent }
  | { kind: 'custom'; key: string; owner: ''; current: CharacterCurrent }

export interface PlannerStateResponse {
  /** The newest capture's `lastSeenAt` (null without one): what `base` must be to write. */
  capturedAt: number | null
  adjustments: InventoryAdjustment[]
  overrides: CurrentOverride[]
  /**
   * With `?at=` (time travel): when recording of hand-set state began, and
   * whether `at` is after it. Before it (`recorded` false) goals are unknown
   * (none are answered) and marks are those last changed by then.
   */
  history?: ProgressHistory
}

export type CustomTask = z.infer<typeof customTask>
export type TaskMode = (typeof TASK_MODES)[number]
export type PlannerTaskInput = z.input<typeof plannerTaskInput>

/** A stored task (see `plannerTaskInput`). */
export type PlannerTask =
  | {
      kind: 'builtin'
      id: string
      next?: number | null
      hidden?: boolean
      updatedAt: number
    }
  | {
      kind: 'custom'
      id: string
      task: CustomTask
      due: string
      position?: number
      updatedAt: number
    }

export interface PlannerTasksResponse {
  /** Built-in ones first, custom ones by position (then as made). */
  tasks: PlannerTask[]
}

// ------------------------------------------------------------- wish history

/** Records per `POST /api/wishes/import` (irminsul chunks above it). */
export const WISH_IMPORT_MAX_RECORDS = 2_000
/** Records per website import request (`POST /api/accounts/:id/wishes/import`). */
export const WISH_SITE_IMPORT_MAX_RECORDS = 20_000

const wishText = (max: number) =>
  z
    .union([z.string(), z.number()])
    .transform((v) => String(v))
    .pipe(z.string().max(max))

/** One record as the game's history API lists it (extra fields are ignored). */
export const wishRecordSchema = z.object({
  id: wishText(24).optional(),
  uid: wishText(12).optional(),
  gacha_type: wishText(8),
  time: wishText(32),
  name: z.string().max(80),
  item_type: wishText(32).optional(),
  rank_type: wishText(4).optional(),
  item_id: wishText(16).optional(),
})

const wishImportFields = {
  /** Hours from UTC of the records' times; the account's (by UID) when left out. */
  timezone: z.number().int().min(-12).max(14).optional(),
  region: z.string().max(32).optional(),
  lang: z.string().max(16).optional(),
}

/** `POST /api/wishes/import` (irminsul, import key or token). */
export const wishImportRequest = z.object({
  uid: z.string().regex(/^\d{9,10}$/, 'A UID is 9 or 10 digits'),
  ...wishImportFields,
  records: z.array(wishRecordSchema).max(WISH_IMPORT_MAX_RECORDS),
})

/** `POST /api/accounts/:id/wishes/import` (the website: a converted file). */
export const wishSiteImportRequest = z.object({
  /** The file's UID: records of another are skipped. */
  uid: z
    .string()
    .regex(/^\d{9,10}$/)
    .optional(),
  ...wishImportFields,
  records: z.array(wishRecordSchema).max(WISH_SITE_IMPORT_MAX_RECORDS),
})

/** Wishes per `POST /api/wishes/live`. */
export const LIVE_WISHES_PER_REQUEST = 200

/**
 * `POST /api/wishes/live` (docs/plans/live-wishes.md). Each wish is read by
 * `liveWishSchema` on its own: a bad one is counted, the others are kept.
 */
export const liveWishesRequest = z.object({
  uid: z
    .union([z.string(), z.number()])
    .transform((v) => String(v))
    .pipe(z.string().regex(/^\d{9,10}$/, 'A UID is 9 or 10 digits')),
  wishes: z.array(z.unknown()).max(LIVE_WISHES_PER_REQUEST),
})

/**
 * A wish as the game answered it: `time` is Unix seconds (UTC), `items` the
 * pulled items' ids in order, `radiance` the reply's Capturing Radiance flag
 * when it is known (Character Event only).
 */
export const liveWishSchema = z.object({
  time: z.number().int().min(1_600_000_000).max(9_999_999_999),
  gacha_type: z.literal([100, 200, 301, 302, 400, 500]),
  items: z
    .array(
      z.union([
        z.number().int().min(10_000_001).max(10_000_999),
        z.number().int().min(11_000).max(15_999),
      ]),
    )
    .min(1)
    .max(10),
  radiance: z.boolean().optional(),
})

export interface LiveWishesResponse {
  accountId: number
  /** Wishes that were new. */
  stored: number
  /** Wishes already held, live or in the official history. */
  known: number
  /** Wishes that could not be read: sending them again changes nothing. */
  rejected: number
}

/** Highest game id held per UIGF banner type ("301" includes 400), as decimal text. */
export type WishNewest = Record<'100' | '200' | '301' | '302' | '500', string | null>

/** `GET /api/wishes/cursor?uid=`. */
export interface WishCursorResponse {
  uid: string
  /** null: no account has this UID yet (a user key makes one on import). */
  accountId: number | null
  newest: WishNewest
  /**
   * Per banner the newest stored pull's time, "YYYY-MM-DD HH:MM:SS" on the
   * account's server clock (as the game's records write times), counting
   * pulls without game ids (from a paimon.moe / UIGF backup) too; null when
   * none. irminsul stops paging at the first record older than it.
   */
  newestTime: WishNewest
}

export interface WishImportResponse {
  accountId: number
  /** Records that were new. */
  added: number
  /** Records already held. */
  known: number
  /** Records left out (another UID's, or a banner type this server does not know). */
  skipped?: number
  /** Pulls without game ids (paimon.moe imports) that these records replaced. */
  replaced?: number
  newest: WishNewest
}

/** `GET /api/accounts/:id/wishes`: the stored chunks, decoded in the browser. */
export interface WishHistoryResponse {
  /** Hours from UTC of the stored times (null: no history yet). */
  timezone: number | null
  /** Moves on every change (the ETag). */
  version: number
  chunks: { banner: 100 | 200 | 301 | 302 | 500; data: string }[]
  /** Bytes stored. */
  bytes: number
  /** When new pulls were last stored (Unix ms; null: no history yet). */
  updatedAt?: number | null
  /** Wishes told live and what the game said of 5★s (wish/live.ts); absent when none. */
  live?: WishLive
}
