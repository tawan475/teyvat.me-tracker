/**
 * What a map comment's plain text turns into on screen
 * (components/map/MapComments.vue): its links highlighted, a YouTube link
 * played in place and a link to a picture shown as one. All of it happens in
 * the reader's browser; the server stores the text alone.
 *
 * A picture is fetched from the host its writer chose, which then sees the
 * reader's address. So only hosts in `PICTURE_HOSTS` load by themselves;
 * any other waits for a click (the user's pick, 2026-11-30).
 */

/** Picture hosts that load without a click: large public image hosts. */
export const PICTURE_HOSTS: readonly string[] = [
  'i.imgur.com',
  'i.redd.it',
  'cdn.discordapp.com',
  'media.discordapp.net',
  'pbs.twimg.com',
  'upload-os-bbs.hoyolab.com',
  'static.wikia.nocookie.net',
]

const PICTURE_END = /\.(?:png|jpe?g|webp|gif)$/i
const YOUTUBE_ID = /^[\w-]{11}$/
/** Punctuation that ends a sentence, not a link. */
const TRAILING = /[.,;:!?'"”’)\]>]+$/
const LINK = /https:\/\/[^\s<>"'`]+/g

export type CommentPart =
  | { type: 'text'; text: string }
  | { type: 'link'; text: string; url: string }

export type CommentMedia =
  | { kind: 'video'; id: string; url: string }
  | { kind: 'picture'; url: string; host: string; auto: boolean }

/** A parsed https link, or null when the text is not one. */
function parse(text: string): URL | null {
  try {
    const url = new URL(text)
    // No sign-in part and a real host: a link that is what it looks like.
    if (url.protocol !== 'https:' || url.username || url.password) return null
    if (!url.hostname.includes('.')) return null
    return url
  } catch {
    return null
  }
}

/** The video id of a YouTube link (watch, youtu.be, shorts, embed, live), or null. */
export function youtubeId(url: URL): string | null {
  const host = url.hostname.replace(/^(?:www|m|music)\./, '')
  let id: string | null = null
  if (host === 'youtu.be') id = url.pathname.slice(1).split('/')[0] ?? null
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const [, first, second] = url.pathname.split('/')
    if (first === 'watch') id = url.searchParams.get('v')
    else if (first === 'shorts' || first === 'embed' || first === 'live') id = second ?? null
  }
  return id && YOUTUBE_ID.test(id) ? id : null
}

function mediaOf(url: URL): CommentMedia | null {
  const id = youtubeId(url)
  if (id) return { kind: 'video', id, url: url.href }
  if (PICTURE_END.test(url.pathname)) {
    return {
      kind: 'picture',
      url: url.href,
      host: url.hostname,
      auto: PICTURE_HOSTS.includes(url.hostname),
    }
  }
  return null
}

/** How many videos and pictures one comment shows; further links stay links. */
export const MEDIA_PER_COMMENT = 2

/**
 * A comment's text as parts (text and https links, in order) and the media
 * its links name (each address once, `MEDIA_PER_COMMENT` at most).
 */
export function readComment(body: string): { parts: CommentPart[]; media: CommentMedia[] } {
  const parts: CommentPart[] = []
  const media: CommentMedia[] = []
  const seen = new Set<string>()
  let at = 0
  for (const match of body.matchAll(LINK)) {
    const raw = match[0].replace(TRAILING, '')
    const url = parse(raw)
    if (!url) continue
    const start = match.index
    if (start > at) parts.push({ type: 'text', text: body.slice(at, start) })
    parts.push({ type: 'link', text: raw, url: url.href })
    at = start + raw.length
    const found = mediaOf(url)
    if (found && !seen.has(found.url) && media.length < MEDIA_PER_COMMENT) {
      seen.add(found.url)
      media.push(found)
    }
  }
  if (at < body.length) parts.push({ type: 'text', text: body.slice(at) })
  return { parts, media }
}

/** A link's text without `https://` and cut to `max` characters. */
export function shortLink(text: string, max = 38): string {
  const bare = text.replace(/^https:\/\/(?:www\.)?/, '')
  return bare.length > max ? `${bare.slice(0, max - 1)}…` : bare
}
