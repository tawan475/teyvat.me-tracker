import { describe, expect, it } from 'vitest'
import template from '../sw-template.js?raw'

const MARKERS = 'https://cdn.example/markers/'
const MAP = 'https://cdn.example/map/'

/** A Cache Storage in memory: one Map of URL to Response per cache name, in insertion order. */
function memoryCaches() {
  const stores = new Map<string, Map<string, Response>>()
  const open = async (name: string) => {
    let store = stores.get(name)
    if (!store) stores.set(name, (store = new Map()))
    const s = store
    const url = (r: string | Request) => (typeof r === 'string' ? r : r.url)
    return {
      match: async (r: string | Request) => s.get(url(r))?.clone(),
      put: async (r: string | Request, response: Response) => void s.set(url(r), response),
      delete: async (r: string | Request) => s.delete(url(r)),
      keys: async () => [...s.keys()].map((u) => new Request(u)),
    }
  }
  return {
    stores,
    api: {
      open,
      keys: async () => [...stores.keys()],
      delete: async (n: string) => stores.delete(n),
    },
  }
}

/**
 * Runs the service worker's own source (placeholders filled) against fake
 * `caches` and `fetch`, and returns a way to send it a GET.
 */
async function worker(answer: (url: string) => Response | Promise<Response>) {
  const caches = memoryCaches()
  const asked: string[] = []
  const listeners = new Map<string, (event: unknown) => void>()
  const self = {
    addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
    location: { origin: 'https://site.example' },
    registration: {},
    clients: {},
  }
  const fetch = async (input: string | Request) => {
    const url = typeof input === 'string' ? input : input.url
    asked.push(url)
    return answer(url)
  }
  const source = template
    .replace("'__BUILD__'", JSON.stringify('test'))
    .replace('__PRECACHE__', '[]')
    .replace('__BUILT__', '[]')
    .replace('__IMAGE_HOSTS__', JSON.stringify(['cdn.example']))
    .replace('__MAP_PREFIXES__', JSON.stringify([MAP]))
    .replace('__MARKER_PREFIX__', JSON.stringify(MARKERS))
  new Function('self', 'caches', 'fetch', source)(self, caches.api, fetch)
  const get = async (url: string): Promise<Response | undefined> => {
    let responded: Promise<Response> | undefined
    listeners.get('fetch')!({
      request: new Request(url),
      respondWith: (p: Promise<Response>) => (responded = p),
    })
    return responded
  }
  const kept = () => [...(caches.stores.get('gdt-markers-v1')?.keys() ?? [])]
  const drop = (url: string) => caches.stores.get('gdt-markers-v1')?.delete(url)
  return { get, asked, kept, drop }
}

const index = (rev: string) =>
  new Response(JSON.stringify({ v: 1, rev, idBase: 1e9, langs: ['en'], maps: {} }), {
    headers: { 'content-type': 'application/json' },
  })

describe('service worker: marker files', () => {
  it('keeps revision files cache-first', async () => {
    let n = 0
    const sw = await worker(() => new Response(`{"v":1,"n":${++n}}`))
    const url = `${MARKERS}00000001/kinds.json`
    expect(await (await sw.get(url))!.text()).toBe('{"v":1,"n":1}')
    expect(await (await sw.get(url))!.text()).toBe('{"v":1,"n":1}')
    expect(sw.asked).toEqual([url])
    expect(sw.kept()).toEqual([url])
  })

  it('never keeps an error answer', async () => {
    const sw = await worker(() => new Response('gone', { status: 404 }))
    expect((await sw.get(`${MARKERS}00000001/kinds.json`))!.status).toBe(404)
    expect(sw.kept()).toEqual([])
  })

  it('reads the index from the network, the kept copy only offline', async () => {
    let rev = '00000001'
    let offline = false
    const sw = await worker((url) => {
      if (offline) throw new TypeError('offline')
      return url.endsWith('index.json') ? index(rev) : new Response('{}')
    })
    expect((await (await sw.get(`${MARKERS}index.json`))!.json<{ rev: string }>()).rev).toBe(
      '00000001',
    )
    rev = '00000002'
    expect((await (await sw.get(`${MARKERS}index.json`))!.json<{ rev: string }>()).rev).toBe(
      '00000002',
    )
    offline = true
    expect((await (await sw.get(`${MARKERS}index.json`))!.json<{ rev: string }>()).rev).toBe(
      '00000002',
    )
    expect(sw.asked.filter((u) => u.endsWith('index.json'))).toHaveLength(3)
  })

  it('keeps the revision before the new one, and drops older ones', async () => {
    let rev = '00000001'
    const sw = await worker((url) => (url.endsWith('index.json') ? index(rev) : new Response('{}')))
    await sw.get(`${MARKERS}index.json`)
    await sw.get(`${MARKERS}00000001/teyvat/chests.json`)
    // The index fetched revision 1's kinds before taking it.
    expect(sw.kept().sort()).toEqual([
      `${MARKERS}00000001/index.json`,
      `${MARKERS}00000001/kinds.json`,
      `${MARKERS}00000001/teyvat/chests.json`,
      `${MARKERS}index.json`,
    ])
    rev = '00000002'
    await sw.get(`${MARKERS}index.json`)
    // Revision 1 stays (a tab that read it keeps working); 2's kinds came with its index.
    expect(sw.kept().filter((u) => u.includes('/00000001/'))).toHaveLength(3)
    expect(sw.kept()).toContain(`${MARKERS}00000002/kinds.json`)
    // Read again: nothing dropped.
    await sw.get(`${MARKERS}index.json`)
    expect(sw.kept().filter((u) => u.includes('/00000001/'))).toHaveLength(3)
    rev = '00000003'
    await sw.get(`${MARKERS}index.json`)
    expect(sw.kept().filter((u) => u.includes('/00000001/'))).toEqual([])
    expect(sw.kept().filter((u) => u.includes('/00000002/'))).toHaveLength(2)
    expect(sw.kept().filter((u) => u.includes('/00000003/'))).toHaveLength(2)
    expect(sw.kept().length).toBeLessThanOrEqual(400)
  })

  it("keeps the old revision until the new one's kinds.json is cached", async () => {
    let rev = '00000001'
    let kindsDown = false
    const sw = await worker((url) => {
      if (url.endsWith('/index.json') && !url.includes('/0000000')) return index(rev)
      if (url.endsWith('00000002/kinds.json') && kindsDown) throw new TypeError('offline')
      return new Response('{}')
    })
    await sw.get(`${MARKERS}index.json`)
    await sw.get(`${MARKERS}00000001/teyvat/chests.json`)
    rev = '00000002'
    kindsDown = true
    // The network names 2, but its kinds can't be had: the page gets revision 1's index.
    const answer = await sw.get(`${MARKERS}index.json`)
    expect((await answer!.json<{ rev: string }>()).rev).toBe('00000001')
    expect(sw.kept().filter((u) => u.includes('/00000001/'))).toHaveLength(3)
    expect(sw.kept().some((u) => u.includes('/00000002/'))).toBe(false)
    kindsDown = false
    expect((await (await sw.get(`${MARKERS}index.json`))!.json<{ rev: string }>()).rev).toBe(
      '00000002',
    )
  })

  it('offline, answers the newest kept index whose kinds.json is kept', async () => {
    let rev = '00000001'
    let offline = false
    const sw = await worker((url) => {
      if (offline) throw new TypeError('offline')
      return url.endsWith('index.json') ? index(rev) : new Response('{}')
    })
    await sw.get(`${MARKERS}index.json`)
    rev = '00000002'
    await sw.get(`${MARKERS}index.json`)
    offline = true
    expect((await (await sw.get(`${MARKERS}index.json`))!.json<{ rev: string }>()).rev).toBe(
      '00000002',
    )
    // Nothing kept at all: the failure is passed on.
    const empty = await worker(() => {
      throw new TypeError('offline')
    })
    await expect(empty.get(`${MARKERS}index.json`)!).rejects.toThrow()
  })

  it("falls back to an older kept index when the newest one's kinds.json is gone", async () => {
    let rev = '00000001'
    let offline = false
    const sw = await worker((url) => {
      if (offline) throw new TypeError('offline')
      return url.endsWith('index.json') ? index(rev) : new Response('{}')
    })
    await sw.get(`${MARKERS}index.json`)
    rev = '00000002'
    await sw.get(`${MARKERS}index.json`)
    sw.drop(`${MARKERS}00000002/kinds.json`)
    offline = true
    expect((await (await sw.get(`${MARKERS}index.json`))!.json<{ rev: string }>()).rev).toBe(
      '00000001',
    )
  })

  it('does not keep an index it cannot read', async () => {
    const sw = await worker(() => new Response('<html>'))
    expect(await (await sw.get(`${MARKERS}index.json`))!.text()).toBe('<html>')
    expect(sw.kept()).toEqual([])
  })

  it('leaves map tiles to the map cache', async () => {
    const sw = await worker(() => new Response('x', { headers: { 'content-type': 'image/webp' } }))
    await sw.get(`${MAP}teyvat/r/tiles/1/0/0.webp`)
    expect(sw.kept()).toEqual([])
  })
})
