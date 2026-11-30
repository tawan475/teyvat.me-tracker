/**
 * Importing a player's own marks from HoYoLAB's interactive map (README "Map
 * marks and chests"): the player, signed in at hoyolab.com, opens one link
 * per map (`markListUrl`), saves what the tab shows (or copies it) and drops
 * or pastes it here. This reads those bodies, keeps the (map id, point id)
 * pairs and nothing else; the server turns them into our marker numbers
 * (`POST /api/accounts/:id/map-marks/import`). Pure: no fetch, nothing sent.
 *
 * A body is `{"retcode":0,"message":"OK","data":{"list":[{"point_id",
 * "map_id","label_id",…}]}}`; several may come in one input (pasted one
 * after another, or as an array), and a browser's saved JSON viewer page
 * (HTML with the body in a `<pre>`) is read too. Anything that looks like a
 * sign-in credential is refused whole and never kept.
 */

/** HoYoLAB's map ids, in their order: Teyvat, Enkanomiya, The Chasm, Sea of Bygone Eras, Ancient Sacred Mountain, Temple of Space, the Nod-Krai moon map. */
export const HOYOLAB_MAP_IDS = [2, 7, 9, 34, 36, 37, 40] as const

/** The link that lists a signed-in player's marks on one HoYoLAB map. */
export const markListUrl = (mapId: number): string =>
  'https://sg-public-api.hoyolab.com/common/map_user/ys_obc/v1/map/point/mark_map_point_list' +
  `?map_id=${mapId}&app_sn=ys_obc&lang=en-us`

export const MAP_IMPORT_LIMITS = {
  /** Bytes one file may have; larger ones are refused unread. */
  fileBytes: 5 * 1024 * 1024,
  /** Marks one import sends (the server's limit too). */
  marks: 20_000,
} as const

/** HoYoLAB labels we take from Capture, not from marks: Statues of The Seven (2) and Teleport Waypoints (3). */
export const CAPTURE_LABELS: ReadonlySet<number> = new Set([2, 3])

/** One input read: its marks (map id, point id), deduplicated, and the waypoints and statues left out. */
export interface MarkImportPart {
  points: [map: number, point: number][]
  /** The waypoints' and statues' keys (`map:point`). */
  leftOut: string[]
}

export type MarkImportRefusal =
  /** It holds what looks like a sign-in cookie or token: refused whole, never kept. */
  | { code: 'credential' }
  /** HoYoLAB answered an error (not signed in…): its own message. */
  | { code: 'retcode'; retcode: number; message: string }
  /** No HoYoLAB mark list in it. */
  | { code: 'unknown' }
  | { code: 'tooBig' }
  | { code: 'tooMany' }

export type MarkImportRead =
  | { ok: true; part: MarkImportPart }
  | { ok: false; refused: MarkImportRefusal }

/** Cookie and token names of a HoYoLAB sign-in, and the shapes of a copied header. */
const CREDENTIAL =
  /ltoken|ltuid|cookie_token|account_id_v2|mi18nLang|account_mid|login_ticket|stoken|cookie\s*:|bearer\s/i

/** Whether a text looks like it holds a sign-in credential. */
export const looksLikeCredential = (text: string): boolean => CREDENTIAL.test(text)

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}
const unescapeHtml = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code =
        name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1))
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    return ENTITIES[name.toLowerCase()] ?? whole
  })

/** A saved HTML page (a browser's JSON viewer): the text of its `<pre>` blocks; any other text as is. */
function unwrapHtml(text: string): string {
  if (!/^\s*</.test(text)) return text
  const pres = [...text.matchAll(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi)].map((m) => m[1]!)
  const inner = pres.length ? pres.join('\n') : text.replace(/<[^>]*>/g, ' ')
  return unescapeHtml(inner.replace(/<[^>]*>/g, ''))
}

/** Every top-level JSON object or array in the text that parses (bodies pasted one after another). */
function jsonValues(text: string): unknown[] {
  const out: unknown[] = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch !== '{' && ch !== '[') {
      i++
      continue
    }
    let depth = 0
    let inString = false
    let end = -1
    for (let j = i; j < text.length; j++) {
      const c = text[j]
      if (inString) {
        if (c === '\\') j++
        else if (c === '"') inString = false
      } else if (c === '"') inString = true
      else if (c === '{' || c === '[') depth++
      else if (c === '}' || c === ']') {
        depth--
        if (depth === 0) {
          end = j
          break
        }
      }
    }
    if (end < 0) break
    try {
      out.push(JSON.parse(text.slice(i, end + 1)))
      i = end + 1
    } catch {
      i++
    }
  }
  return out
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isId = (v: unknown, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max

/** The HoYoLAB bodies in a parsed value (one, or an array of them). */
function bodies(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(bodies)
  return isObject(value) && 'retcode' in value ? [value] : []
}

/**
 * Reads one input (a file's text or a pasted text). Refuses it whole when
 * it looks like it holds a credential, when HoYoLAB answered an error, when
 * there is no mark list in it, or past the limits.
 */
export function readMarkImport(text: string): MarkImportRead {
  if (text.length > MAP_IMPORT_LIMITS.fileBytes) return { ok: false, refused: { code: 'tooBig' } }
  if (looksLikeCredential(text)) return { ok: false, refused: { code: 'credential' } }
  const found = jsonValues(unwrapHtml(text.replace(/^﻿/, ''))).flatMap(bodies)
  if (!found.length) return { ok: false, refused: { code: 'unknown' } }
  const seen = new Set<string>()
  const points: [number, number][] = []
  const leftOut: string[] = []
  let lists = 0
  for (const body of found) {
    if (body.retcode !== 0) {
      return {
        ok: false,
        refused: {
          code: 'retcode',
          retcode: typeof body.retcode === 'number' ? body.retcode : NaN,
          message: typeof body.message === 'string' ? body.message.slice(0, 200) : '',
        },
      }
    }
    const list = isObject(body.data) ? body.data.list : undefined
    if (!Array.isArray(list)) continue
    lists++
    for (const row of list) {
      if (!isObject(row) || !isId(row.map_id, 9_999) || !isId(row.point_id, 2_147_483_647)) continue
      const key = `${row.map_id}:${row.point_id}`
      if (seen.has(key)) continue
      seen.add(key)
      if (typeof row.label_id === 'number' && CAPTURE_LABELS.has(row.label_id)) {
        leftOut.push(key)
        continue
      }
      points.push([row.map_id, row.point_id])
    }
  }
  if (!lists) return { ok: false, refused: { code: 'unknown' } }
  if (points.length > MAP_IMPORT_LIMITS.marks) return { ok: false, refused: { code: 'tooMany' } }
  return { ok: true, part: { points, leftOut } }
}

/** Several inputs' marks as one import: deduplicated, counted per map (HoYoLAB map id). */
export interface MarkImportPlan {
  points: [map: number, point: number][]
  perMap: Map<number, number>
  leftOut: number
}

/** The parts as one import; null past the marks limit (the last part added is then refused). */
export function combineMarkImports(parts: readonly MarkImportPart[]): MarkImportPlan | null {
  const seen = new Set<string>()
  const points: [number, number][] = []
  const perMap = new Map<number, number>()
  const leftOut = new Set<string>()
  for (const part of parts) {
    for (const key of part.leftOut) leftOut.add(key)
    for (const [map, point] of part.points) {
      const key = `${map}:${point}`
      if (seen.has(key)) continue
      seen.add(key)
      points.push([map, point])
      perMap.set(map, (perMap.get(map) ?? 0) + 1)
    }
  }
  return points.length > MAP_IMPORT_LIMITS.marks ? null : { points, perMap, leftOut: leftOut.size }
}
