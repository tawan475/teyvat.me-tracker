/**
 * A map point's guide from HoYoLAB's interactive map (1.21.26, the user's
 * pick B on https://claude.ai/artifact/6nQ7G4zuiEfT5GtEJt95iG): the text,
 * picture and credits players wrote there, shown in our point card.
 * HoYoLAB's API answers browsers only on its own site, so the Worker
 * (routes/map-guide.ts) forwards one request per card and stores nothing:
 * no database row, no cache, no log of what came back (the user's legal
 * call: never keep their guides). The picture is loaded by the browser
 * straight from HoYoverse's own hosts, never through us.
 */

/** What the card shows. Absent parts are left out; at least `text` or `picture` is there. */
export interface MapGuide {
  /** The guide's text, line breaks kept, plain text (never HTML). */
  text?: string
  /** A picture on one of HoYoverse's hosts (`GUIDE_PICTURE_HOSTS`), https only. */
  picture?: string
  /** Who wrote it, as HoYoLAB names them. */
  author?: string
  /** Who corrected it since, newest first, at most `GUIDE_MAX_CREDITS`. */
  credits?: string[]
  /** When HoYoLAB says it last changed, `YYYY-MM-DD`. */
  updated?: string
}

export interface MapGuideResponse {
  /** Null when HoYoLAB has no guide for the point (or none we can show). */
  guide: MapGuide | null
}

/** HoYoLAB's map language codes (the site's 15 languages, map-model.ts HOYOLAB_LANGS). */
export const GUIDE_LANGS: readonly string[] = Object.freeze([
  'en-us',
  'zh-cn',
  'zh-tw',
  'ja-jp',
  'ko-kr',
  'es-es',
  'fr-fr',
  'ru-ru',
  'th-th',
  'vi-vn',
  'de-de',
  'id-id',
  'pt-pt',
  'it-it',
  'tr-tr',
])

/** The hosts a guide picture may come from: HoYoverse's and HoYoLAB's own upload hosts. */
export const GUIDE_PICTURE_HOSTS: readonly string[] = Object.freeze([
  'webstatic.hoyoverse.com',
  'act-upload.hoyoverse.com',
  'act.hoyoverse.com',
  'upload-os-bbs.hoyolab.com',
  'upload-static.hoyoverse.com',
  'hyl-static-res-prod.hoyolab.com',
])

export const GUIDE_MAX_TEXT = 4_000
export const GUIDE_MAX_NAME = 64
export const GUIDE_MAX_CREDITS = 5

/** HoYoLAB's point info URL (the static API their map page reads). */
export function guideInfoUrl(map: number, point: number, lang: string): string {
  return (
    'https://sg-public-api-static.hoyolab.com/common/map_user/ys_obc/v1/map/point/info' +
    `?map_id=${map}&point_id=${point}&app_sn=ys_obc&lang=${GUIDE_LANGS.includes(lang) ? lang : 'en-us'}`
  )
}

const clip = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined
  // Control characters out (line breaks and tabs stay), outer space trimmed.
  const text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()
  return text ? text.slice(0, max) : undefined
}

/** A picture URL we let the browser load: https on a listed host, nothing else. */
export function guidePicture(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2_048) return undefined
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
  return GUIDE_PICTURE_HOSTS.includes(url.hostname) ? url.toString() : undefined
}

/**
 * The guide in HoYoLAB's point info answer (`{retcode, data: {info,
 * correct_user_list}}`), or null when it has none we can show: a refusal,
 * another shape, or neither text nor a picture we allow.
 */
export function readGuide(answer: unknown): MapGuide | null {
  const a = answer as {
    retcode?: unknown
    data?: {
      info?: Record<string, unknown>
      correct_user_list?: unknown
      last_update_time?: unknown
    }
  } | null
  if (!a || a.retcode !== 0 || typeof a.data !== 'object' || !a.data) return null
  const info = a.data.info
  if (!info || typeof info !== 'object') return null
  const guide: MapGuide = {}
  const text = clip(info.content, GUIDE_MAX_TEXT)
  if (text) guide.text = text
  const picture = guidePicture(info.img)
  if (picture) guide.picture = picture
  if (!guide.text && !guide.picture) return null
  const author = clip(info.author_name, GUIDE_MAX_NAME)
  if (author) guide.author = author
  const list = Array.isArray(a.data.correct_user_list) ? a.data.correct_user_list : []
  const credits: string[] = []
  for (const entry of list) {
    const name = clip((entry as { name?: unknown } | null)?.name, GUIDE_MAX_NAME)
    if (name && name !== author && !credits.includes(name)) credits.push(name)
    if (credits.length >= GUIDE_MAX_CREDITS) break
  }
  if (credits.length) guide.credits = credits
  const when = [a.data.last_update_time, info.ctime].find(
    (v): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v),
  )
  if (when) guide.updated = when.slice(0, 10)
  return guide
}
