/* Service worker, emitted as /sw.js by the `service-worker` plugin in vite.config.ts,
 * which replaces the six placeholders below. Plain JS on purpose: it runs as-is.
 *
 * - The hashed build files (/assets/*) live in one cache across builds: a
 *   file's name changes with its content, so install fetches only the startup
 *   files this device doesn't hold yet (after a deploy, only what changed), and
 *   activate drops the files the new build no longer has. Other chunks are
 *   cached when first used. The app shell (/, icons) is kept per build. A new
 *   version waits until the page asks it to take over (the "update available"
 *   banner), so a tab never runs a mix.
 * - Navigations are network-first (a deploy always serves fresh HTML), falling
 *   back to the cached app shell offline.
 * - /api is never cached: account data on a shared device is readable by the
 *   next person who opens it.
 * - Game images come from static.nanoka.cc, or from gi-cdn (workers.dev) for
 *   the names that host lacks (src/lib/assets.ts; the hosts are the game
 *   data's IMAGE_HOST and GI_CDN_HOST), and are kept cache-first in their own
 *   bounded cache across builds. They are fetched in CORS mode (both allow
 *   any origin), so only real image responses are kept, never an error page or an opaque
 *   response (which would also count megabytes against the storage quota).
 *   Bump IMAGES' version to drop them.
 * - Map tiles and floor pictures (URLs under the map host, gi-cdn's /map/,
 *   game data's MAP_HOST) are kept cache-first in their own bounded cache, so
 *   panning the map never pushes the icons out of IMAGES. They are matched
 *   before the image hosts (gi-cdn is one of those too). Their URLs carry a
 *   revision, so a kept tile never goes stale. Bump MAP's version to drop them.
 * - The map's marker files (gi-cdn's /markers/, src/data/map-marker-data.ts)
 *   have a cache of their own, not MAP: they are JSON (MAP keeps only images)
 *   and few, and a cache holding only them drops an old revision's files by
 *   their path without walking thousands of tiles; MAP's tile cap never pushes
 *   them out either. Files under markers/<rev>/ never change: cache-first.
 *   markers/index.json names the live revision: network-first (the browser's
 *   own max-age still applies). A new revision is taken only once its
 *   kinds.json is in the cache (fetched then if need be); until then, and
 *   offline or on an error, the page gets the newest kept index whose
 *   kinds.json is kept, so it works from the cache. Moving to a new revision
 *   drops the files of every revision but it and the one before it (a tab
 *   that read the old index keeps working offline): two revisions, ~200
 *   files, stay well under MAX_MARKERS.
 * - Notifications (the planner's resin alerts) are shown by the open page
 *   through here; a click focuses a tab of the site or opens the page.
 */

const BUILD = '__BUILD__'
/** The shell and the startup files, cached at install. */
const PRECACHE = __PRECACHE__
/** This build's files under /assets/, four characters of each one's hash (built-tags.ts). */
const BUILT = new Set(__BUILT__.match(/.{4}/g))
/** Whether a kept file is this build's (one without a hash in its name never is). */
const isBuilt = (path) => BUILT.has(/-([\w-]{4})[\w-]{4}\.\w+$/.exec(path)?.[1])
const CACHE = `gdt-${BUILD}`
/** Hashed build files, shared by every build. */
const ASSETS = 'gdt-assets'
/** Image hosts: nanoka, and gi-cdn for the few names nanoka lacks. */
const IMAGE_HOSTS = __IMAGE_HOSTS__
const IMAGES = 'gdt-images-v2'
/**
 * Kept with no expiry (nanoka's own `max-age=120` doesn't matter here), up to
 * this many: a large account's weapons, artifacts, materials and splashes fit.
 */
const MAX_IMAGES = 8000
/** URL prefixes of the map tiles and floor pictures (checked before IMAGE_HOSTS). */
const MAP_PREFIXES = __MAP_PREFIXES__
const MAP = 'gdt-map-v1'
/** Teyvat alone has ~6,000 tiles; a visitor sees a fraction of them. */
const MAX_MAP = 6000
/** URL prefix of the map's marker files (checked before IMAGE_HOSTS). */
const MARKER_PREFIX = __MARKER_PREFIX__
const MARKERS = 'gdt-markers-v1'
/** One revision is ~100 files (kinds, names, a file per map and group); a safety cap. */
const MAX_MARKERS = 400
const KEEP = [IMAGES, ASSETS, MAP, MARKERS]

const isAsset = (path) => path.startsWith('/assets/')

/**
 * The site answers a path it has no file for with the app's HTML page, status
 * 200. While a deploy rolls out, a hashed file of the new build can get that
 * answer for a moment; kept, it would stand in for the script for good (the
 * blank page of 2026-12-09). A hashed file is never HTML: such an answer is
 * never kept and never used.
 */
const isPage = (response) => (response.headers.get('content-type') ?? '').includes('text/html')

/** Fetches hashed files into the cache; any that is missing or answered by the page fails the install, which the browser tries again later. */
async function addAssets(cache, paths) {
  await Promise.all(
    paths.map(async (path) => {
      const response = await fetch(path, { cache: 'reload' })
      if (!response.ok || isPage(response)) throw new Error(`not a file yet: ${path}`)
      await cache.put(path, response)
    }),
  )
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const shell = await caches.open(CACHE)
      const assets = await caches.open(ASSETS)
      await shell.addAll(PRECACHE.filter((path) => !isAsset(path)))
      // Only what this device doesn't hold yet: after a deploy, the changed files.
      const missing = []
      for (const path of PRECACHE.filter(isAsset)) {
        const held = await assets.match(path, { ignoreVary: true })
        if (!held || isPage(held)) missing.push(path)
      }
      await addAssets(assets, missing)
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(
        keys
          .filter((key) => key.startsWith('gdt-') && key !== CACHE && !KEEP.includes(key))
          .map((key) => caches.delete(key)),
      )
      // Files of older builds this one no longer has.
      const assets = await caches.open(ASSETS)
      for (const request of await assets.keys()) {
        if (!isBuilt(new URL(request.url).pathname)) {
          await assets.delete(request)
          continue
        }
        // The page kept under a file's name by an older worker.
        const held = await assets.match(request, { ignoreVary: true })
        if (held && isPage(held)) await assets.delete(request)
      }
      // Map tiles an older worker kept in IMAGES (gi-cdn is an image host too): they live in MAP now.
      const images = await caches.open(IMAGES)
      for (const request of await images.keys()) {
        if (MAP_PREFIXES.some((prefix) => request.url.startsWith(prefix))) {
          await images.delete(request)
        }
      }
      await self.registration.navigationPreload?.enable()
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting()
})

/**
 * An alert from the server (Web Push, docs/plans/capture-link.md): the
 * message is `{title, body, tag, url}`. Always shown: browsers require it.
 */
self.addEventListener('push', (event) => {
  let message = {}
  try {
    message = event.data?.json() ?? {}
  } catch {
    message = { body: event.data?.text() ?? '' }
  }
  event.waitUntil(
    self.registration.showNotification(message.title || 'Teyvat.me', {
      body: message.body ?? '',
      tag: message.tag || 'alert',
      renotify: true,
      icon: '/icon-192.png',
      data: { url: message.url || '/app' },
    }),
  )
})

/** An alert (pushed, or a page's resin timer): focus an open tab of the site on its page, else open it. */
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const path = event.notification.data?.url ?? '/'
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin)
      if (open) {
        await open.focus()
        if (path !== '/' && 'navigate' in open) {
          try {
            await open.navigate(new URL(path, self.location.origin).href)
          } catch {
            // Not ours to navigate (opened before this worker): focused is enough.
          }
        }
        return
      }
      return self.clients.openWindow(new URL(path, self.location.origin).href)
    })(),
  )
})

/** Drops the oldest entries beyond `max` (keys come back in insertion order). */
async function trim(cacheName, max) {
  const cache = await caches.open(cacheName)
  const keys = await cache.keys()
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i])
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName)
  // A hashed file's name is its content: a Vary header (a module script's
  // Origin) never makes another copy of it.
  const hit = await cache.match(request, { ignoreVary: true })
  const hashed = cacheName === ASSETS
  if (hit && !(hashed && isPage(hit))) return hit
  if (hit) await cache.delete(request, { ignoreVary: true })
  let response = await fetch(request, hit ? { cache: 'reload' } : undefined)
  if (hashed && isPage(response)) {
    // The browser's own cache may hold the page under this name for a year: the
    // site's /assets/ headers (immutable) go out with the fallback page too. Ask the server.
    response = await fetch(request.url, { cache: 'reload' })
  }
  if (hashed && isPage(response)) {
    // Not deployed yet (or gone): an error the page can retry, never the HTML page as a script.
    return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } })
  }
  if (response.ok) await cache.put(request, response.clone())
  return response
}

/** Game images: cache-first by URL, keeping only `image/*` answers, at most MAX_IMAGES. */
async function cacheImage(request) {
  const cache = await caches.open(IMAGES)
  const hit = await cache.match(request.url)
  if (hit) return hit
  let response
  try {
    response = await fetch(request.url, { mode: 'cors', credentials: 'omit' })
  } catch {
    // Offline, or the host stopped allowing CORS: pass the page's own request through.
    return fetch(request)
  }
  if (response.ok && (response.headers.get('content-type') ?? '').startsWith('image/')) {
    await cache.put(request.url, response.clone())
    trim(IMAGES, MAX_IMAGES)
  }
  return response
}

/** When MAP was last trimmed: a burst of tiles trims it once, not per tile (trim reads every key). */
let mapTrimmedAt = 0

/** Map tiles and floor pictures: cache-first by URL, keeping only `image/*` answers, at most MAX_MAP. */
async function cacheMap(request) {
  const cache = await caches.open(MAP)
  const hit = await cache.match(request.url)
  if (hit) return hit
  let response
  try {
    response = await fetch(request.url, { mode: 'cors', credentials: 'omit' })
  } catch {
    return fetch(request)
  }
  if (response.ok && (response.headers.get('content-type') ?? '').startsWith('image/')) {
    await cache.put(request.url, response.clone())
    const now = Date.now()
    if (now - mapTrimmedAt > 10000) {
      mapTrimmedAt = now
      trim(MAP, MAX_MAP)
    }
  }
  return response
}

/** Marker files: markers/<rev>/… cache-first, markers/index.json network-first; others passed through. */
async function cacheMarkers(request) {
  const cache = await caches.open(MARKERS)
  const path = request.url.slice(MARKER_PREFIX.length)
  if (path === 'index.json') return markerIndex(request, cache)
  if (!/^[0-9a-f]{8}\//.test(path)) return fetch(request)
  const hit = await cache.match(request.url)
  if (hit) return hit
  let response
  try {
    response = await fetch(request.url, { mode: 'cors', credentials: 'omit' })
  } catch {
    return fetch(request)
  }
  if (response.ok) {
    await cache.put(request.url, response.clone())
    trim(MARKERS, MAX_MARKERS)
  }
  return response
}

/** A kept index's copy per revision (`<rev>/index.json`, never asked for by the page). */
const revIndexUrl = (rev) => `${MARKER_PREFIX}${rev}/index.json`

/** The revision a kept index response names, or null. */
async function revOf(response) {
  try {
    const rev = (await response.clone().json())?.rev
    return typeof rev === 'string' && /^[0-9a-f]{8}$/.test(rev) ? rev : null
  } catch {
    return null
  }
}

/** The newest kept index whose kinds.json is kept too (the page works from the cache), or undefined. */
async function keptIndex(cache) {
  const latest = await cache.match(`${MARKER_PREFIX}index.json`)
  const candidates = latest ? [latest] : []
  const copies = (await cache.keys())
    .map((key) => key.url)
    .filter((url) => /^[0-9a-f]{8}\/index\.json$/.test(url.slice(MARKER_PREFIX.length)))
    .reverse()
  for (const url of copies) {
    const copy = await cache.match(url)
    if (copy) candidates.push(copy)
  }
  for (const candidate of candidates) {
    const rev = await revOf(candidate)
    if (rev && (await cache.match(`${MARKER_PREFIX}${rev}/kinds.json`))) return candidate
  }
  return undefined
}

/**
 * The marker index from the network. A new revision is taken (kept, with a
 * copy under its own path) once its kinds.json is cached, then every
 * revision but it and the previous one is dropped. Offline, or when the new
 * revision's kinds.json can't be had, the newest kept index that works from
 * the cache answers instead.
 */
async function markerIndex(request, cache) {
  let response
  try {
    response = await fetch(request.url, {
      mode: 'cors',
      credentials: 'omit',
      ...(request.cache === 'no-cache' ? { cache: 'no-cache' } : {}),
    })
  } catch (error) {
    const kept = await keptIndex(cache)
    if (kept) return kept
    throw error
  }
  if (!response.ok) return (await keptIndex(cache)) ?? response
  const rev = await revOf(response)
  // Not an index: passed on, not kept.
  if (!rev) return response
  const kinds = `${MARKER_PREFIX}${rev}/kinds.json`
  if (!(await cache.match(kinds))) {
    let ok = false
    try {
      const answer = await fetch(kinds, { mode: 'cors', credentials: 'omit' })
      if (answer.ok) {
        await cache.put(kinds, answer)
        ok = true
      }
    } catch {
      // Offline (the index came from the browser's own cache): below.
    }
    if (!ok) return (await keptIndex(cache)) ?? response
  }
  const before = await cache.match(`${MARKER_PREFIX}index.json`)
  const previous = before ? await revOf(before) : null
  await cache.put(`${MARKER_PREFIX}index.json`, response.clone())
  await cache.put(revIndexUrl(rev), response.clone())
  // Only a change of revision drops files: the same one read again keeps the one before it.
  if (previous === rev) return response
  for (const key of await cache.keys()) {
    const path = key.url.slice(MARKER_PREFIX.length)
    if (path === 'index.json' || path.startsWith(`${rev}/`)) continue
    if (previous && path.startsWith(`${previous}/`)) continue
    await cache.delete(key)
  }
  return response
}

async function navigate(event) {
  try {
    const preloaded = await event.preloadResponse
    if (preloaded) return preloaded
    return await fetch(event.request)
  } catch {
    const shell = await caches.match('/', { ignoreSearch: true })
    return (
      shell ?? new Response('Offline', { status: 503, headers: { 'content-type': 'text/plain' } })
    )
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)

  if (MAP_PREFIXES.some((prefix) => request.url.startsWith(prefix))) {
    event.respondWith(cacheMap(request))
    return
  }
  if (request.url.startsWith(MARKER_PREFIX)) {
    event.respondWith(cacheMarkers(request))
    return
  }
  if (IMAGE_HOSTS.includes(url.hostname)) {
    event.respondWith(cacheImage(request))
    return
  }
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/')) return

  if (request.mode === 'navigate') {
    event.respondWith(navigate(event))
    return
  }
  if (isAsset(url.pathname)) {
    event.respondWith(cacheFirst(request, ASSETS))
    return
  }
  if (PRECACHE.includes(url.pathname)) event.respondWith(cacheFirst(request, CACHE))
})
