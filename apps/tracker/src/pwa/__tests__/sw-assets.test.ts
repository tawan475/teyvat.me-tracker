import { describe, expect, it } from 'vitest'
import { builtTags } from '../built-tags'
import template from '../sw-template.js?raw'

const ORIGIN = 'https://site.example'
const FILE = `${ORIGIN}/assets/chunk-AbCd1234.js`

const page = () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html; charset=utf-8' } })
const script = () => new Response('export {}', { headers: { 'content-type': 'text/javascript' } })

/** The worker's own source over a Cache Storage in memory and a fake `fetch`. */
function worker(answer: () => Response, built: string[] = []) {
  const stores = new Map<string, Map<string, Response>>()
  const open = async (name: string) => {
    let store = stores.get(name)
    if (!store) stores.set(name, (store = new Map()))
    const s = store
    const url = (r: string | Request) => new URL(typeof r === 'string' ? r : r.url, ORIGIN).href
    return {
      match: async (r: string | Request) => s.get(url(r))?.clone(),
      put: async (r: string | Request, response: Response) => void s.set(url(r), response),
      delete: async (r: string | Request) => s.delete(url(r)),
      keys: async () => [...s.keys()].map((u) => new Request(u)),
      addAll: async () => {},
    }
  }
  const caches = { open, keys: async () => [...stores.keys()], delete: async (n: string) => stores.delete(n) }
  const listeners = new Map<string, (event: unknown) => void>()
  const self = {
    addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
    location: { origin: ORIGIN },
    registration: {},
    clients: { claim: async () => {} },
  }
  let asked = 0
  const fetch = async () => (asked++, answer())
  const source = template
    .replace("'__BUILD__'", JSON.stringify('test'))
    .replace('__PRECACHE__', JSON.stringify(built))
    .replace('__BUILT__', JSON.stringify(builtTags(built)))
    .replace('__IMAGE_HOSTS__', '[]')
    .replace('__MAP_PREFIXES__', '[]')
    .replace('__MARKER_PREFIX__', JSON.stringify('https://cdn.example/markers/'))
  new Function('self', 'caches', 'fetch', source)(self, caches, fetch)
  const get = (url: string): Promise<Response> => {
    let responded: Promise<Response> | undefined
    listeners.get('fetch')!({ request: new Request(url), respondWith: (p: Promise<Response>) => (responded = p) })
    return responded!
  }
  const run = (type: string): Promise<void> => {
    let done: Promise<void> = Promise.resolve()
    listeners.get(type)!({ waitUntil: (p: Promise<void>) => (done = p) })
    return done
  }
  const held = async () => (await open('gdt-assets')).match(FILE)
  const hold = async (response: Response) => (await open('gdt-assets')).put(FILE, response)
  return { get, run, held, hold, asked: () => asked }
}

describe('service worker: hashed files', () => {
  it('never keeps the HTML page answered for a file not deployed yet', async () => {
    let live = false
    const sw = worker(() => (live ? script() : page()))
    expect((await sw.get(FILE)).status).toBe(404)
    expect(await sw.held()).toBeUndefined()
    live = true
    expect(await (await sw.get(FILE)).text()).toBe('export {}')
    expect((await sw.held())?.headers.get('content-type')).toBe('text/javascript')
  })

  it('replaces a page an older worker kept under a file name', async () => {
    const sw = worker(script)
    await sw.hold(page())
    expect(await (await sw.get(FILE)).text()).toBe('export {}')
    expect((await sw.held())?.headers.get('content-type')).toBe('text/javascript')
  })

  it('drops such a page when the worker takes over', async () => {
    const sw = worker(script, ['/assets/chunk-AbCd1234.js'])
    await sw.hold(page())
    await sw.run('activate')
    expect(await sw.held()).toBeUndefined()
  })

  it('fails the install while a file of the build is answered by the page', async () => {
    const sw = worker(page, ['/assets/chunk-AbCd1234.js'])
    await expect(sw.run('install')).rejects.toThrow('not a file yet')
    expect(await sw.held()).toBeUndefined()
  })

  it('asks the server again when the browser cache answers with the page', async () => {
    // The first answer stands for the browser's HTTP cache, the second for the server.
    let n = 0
    const sw = worker(() => (n++ === 0 ? page() : script()))
    expect(await (await sw.get(FILE)).text()).toBe('export {}')
    expect(sw.asked()).toBe(2)
    expect((await sw.held())?.headers.get('content-type')).toBe('text/javascript')
  })

  it('serves a kept file without asking', async () => {
    const sw = worker(script)
    await sw.hold(script())
    await sw.get(FILE)
    expect(sw.asked()).toBe(0)
  })

  it("keeps this build's files when it takes over, drops another's", async () => {
    const sw = worker(script, ['/assets/other-ZyXw9876.css', '/assets/chunk-AbCd1234.js'])
    await sw.hold(script())
    await sw.run('activate')
    expect(await sw.held()).toBeDefined()

    const next = worker(script, ['/assets/other-ZyXw9876.css', '/assets/chunk-Qq_-5678.js'])
    await next.hold(script())
    await next.run('activate')
    expect(await next.held()).toBeUndefined()
  })

  it('refuses a build file without a hash to know it by', () => {
    expect(builtTags(['assets/a-Qq_-5678.js', 'assets/b.c-AbCd1234.woff2'])).toBe('Qq_-AbCd')
    expect(() => builtTags(['assets/plain.js'])).toThrow('no content hash')
  })
})
