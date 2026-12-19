/**
 * The API's plain values, without zod: the app's pages read these, and one
 * import from ./api would bring every schema (30 KB compressed) with it.
 */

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

/** The word typed to confirm a removal (English in every language). */
export const REMOVE_PART_WORD = 'REMOVE'

/** Artifact slots in GOOD's order (`slotKey`). */
export const ARTIFACT_SLOT_KEYS = ['flower', 'plume', 'sands', 'goblet', 'circlet'] as const

export const ELEMENT_KEYS = ['Anemo', 'Geo', 'Electro', 'Dendro', 'Hydro', 'Pyro', 'Cryo'] as const

export const WEAPON_TYPE_KEYS = ['sword', 'claymore', 'polearm', 'catalyst', 'bow'] as const

/** Members an account may have (pending invites included). */
export const ACCOUNT_MEMBER_LIMIT = 8

/**
 * The close code of a live socket whose session was ended (that device was
 * signed out, or every device): the page checks its session with a refresh
 * and reconnects only if that works.
 */
export const LIVE_SESSION_ENDED_CLOSE = 4003

/** Records per website import request (`POST /api/accounts/:id/wishes/import`). */
export const WISH_SITE_IMPORT_MAX_RECORDS = 20_000
