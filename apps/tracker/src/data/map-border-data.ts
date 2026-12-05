/**
 * The border files from gi-cdn (`BORDER_HOST`), loaded like the marker files
 * (`map-marker-data.ts`): the pointer once, one file per map, each kept in
 * memory. A map the pointer doesn't list has no border (null, nothing
 * fetched). A failure is never thrown at the map: `loadMapBorder` answers
 * null, and the same file is asked again no sooner than BORDER_RETRY_MS
 * later (the markers' recheck interval). A file that answers 404 makes the
 * pointer be read again (a long-lived tab may hold a revision no longer
 * deployed), also at most once per BORDER_RETRY_MS.
 */
import { BORDER_HOST } from './map-host'
import { MARKER_RECHECK_MS } from './map-marker-data'
import { parseBorderFile, parseBorderIndex, type BorderFile, type BorderIndex } from './map-border'

export const BORDER_RETRY_MS = MARKER_RECHECK_MS

class BorderFileError extends Error {
  constructor(
    path: string,
    readonly status: number,
  ) {
    super(`Border ${path}: ${status}`)
  }
}

export interface BorderLoader {
  /** The map's border, or null (none listed, unreadable, failed or not asked again yet). Never rejects. */
  loadMapBorder: (mapId: string) => Promise<BorderFile | null>
}

/** A loader over `host` (ends with `/`) and `fetch`; the page uses `loadMapBorder`. */
export function createBorderLoader(
  host: string,
  get: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
  now: () => number = Date.now,
): BorderLoader {
  const json = async (path: string, init?: RequestInit): Promise<unknown> => {
    const response = await get(`${host}${path}`, init)
    if (!response.ok) throw new BorderFileError(path, response.status)
    return response.json()
  }

  let index: Promise<BorderIndex> | null = null
  let indexFailedAt = -Infinity
  let indexReadAt = -Infinity
  const readIndex = async (init?: RequestInit): Promise<BorderIndex> => {
    const parsed = parseBorderIndex(await json('index.json', init))
    if (!parsed) throw new Error('Border index.json: not readable')
    return parsed
  }
  function loadIndex(): Promise<BorderIndex> {
    if (index) return index
    if (now() - indexFailedAt < BORDER_RETRY_MS)
      return Promise.reject(new Error('Border index: waiting'))
    indexReadAt = now()
    const mine = readIndex()
    index = mine
    mine.catch(() => {
      if (index === mine) {
        index = null
        indexFailedAt = now()
      }
    })
    return mine
  }

  /** Files by `<rev>\n<map>`, and when a file last failed (by map). */
  const files = new Map<string, Promise<BorderFile>>()
  const failedAt = new Map<string, number>()

  async function recheckIndex(): Promise<boolean> {
    if (now() - indexReadAt < BORDER_RETRY_MS) return false
    indexReadAt = now()
    try {
      const before = await index?.catch(() => null)
      const fresh = await readIndex({ cache: 'no-cache' })
      if (fresh.rev === before?.rev) return false
      index = Promise.resolve(fresh)
      return true
    } catch {
      return false
    }
  }

  function loadFile(rev: string, mapId: string): Promise<BorderFile> {
    const key = `${rev}\n${mapId}`
    let found = files.get(key)
    if (!found) {
      const path = `${rev}/${mapId}.json`
      const mine = json(path).then((body) => {
        const file = parseBorderFile(body, mapId)
        if (!file) throw new Error(`Border ${path}: not readable`)
        return file
      })
      mine.catch(() => {
        if (files.get(key) === mine) files.delete(key)
      })
      files.set(key, mine)
      found = mine
    }
    return found
  }

  async function attempt(mapId: string): Promise<BorderFile | null> {
    const live = await loadIndex()
    if (!live.maps.includes(mapId)) return null
    try {
      return await loadFile(live.rev, mapId)
    } catch (error) {
      if (error instanceof BorderFileError && error.status === 404 && (await recheckIndex())) {
        const next = await loadIndex()
        return next.maps.includes(mapId) ? loadFile(next.rev, mapId) : null
      }
      throw error
    }
  }

  async function loadMapBorder(mapId: string): Promise<BorderFile | null> {
    if (now() - (failedAt.get(mapId) ?? -Infinity) < BORDER_RETRY_MS) return null
    try {
      return await attempt(mapId)
    } catch {
      failedAt.set(mapId, now())
      return null
    }
  }

  return { loadMapBorder }
}

/** The page's loader, on gi-cdn. */
export const { loadMapBorder } = createBorderLoader(BORDER_HOST)
