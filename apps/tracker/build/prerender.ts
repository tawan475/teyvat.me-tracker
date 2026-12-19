/// <reference lib="dom" />
// (DOM types: the page.evaluate callbacks run in the page.)
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, extname, join, resolve, sep } from 'node:path'
import type { Browser, Page } from 'puppeteer-core'
import type { Plugin } from 'vite'
import { MAP_HELP_KEY, MAP_HELP_VERSION } from '../src/data/map-help.ts'
import { canonicalUrl, INDEXED_PAGES, sitemapXml } from '../src/router/public-pages.ts'
import { injectPrerender, type RenderedPage } from './prerender-html.ts'
import { PRODUCTION_ORIGIN, robotsFor } from './site-origin.ts'

/**
 * Search engines and AI crawlers (docs/plans/open-site.md §1).
 *
 * `sitemap`: /sitemap.xml from src/router/public-pages.ts, dated by the build,
 * on the build's origin (build/site-origin.ts); for another origin than
 * teyvat.me, robots.txt's Sitemap line too.
 *
 * `prerender`: after the client build is written, each indexed page is opened
 * in headless Chrome against the built files (a small local server; /api
 * answers 401, so pages render signed out; requests to other hosts are
 * refused), and its rendered #app, title and description are written into a
 * copy of index.html: `/` → index.html, `/developers` → developers.html (the
 * Worker's assets serve that at /developers). The app replaces that HTML when
 * it mounts (src/main.ts waits for the route first, so nothing blinks);
 * index.html's head script hides it in another language or when index.html is
 * the fallback for another route.
 *
 * Chrome: `CHROME_PATH`, else the usual install paths (GitHub's Ubuntu runners
 * have google-chrome). `PRERENDER=0` skips the step (the pages then work as
 * before, rendered by the app alone).
 */
export function sitemap(origin = PRODUCTION_ORIGIN): Plugin {
  return {
    name: 'sitemap',
    apply: 'build',
    generateBundle() {
      if (this.environment.name !== 'client') return
      const lastmod = new Date().toISOString().slice(0, 10)
      this.emitFile({
        type: 'asset',
        fileName: 'sitemap.xml',
        source: sitemapXml(lastmod, INDEXED_PAGES, origin),
      })
    },
    writeBundle(options) {
      // public/robots.txt is copied as is; another origin gets its own Sitemap line.
      if (this.environment.name !== 'client' || origin === PRODUCTION_ORIGIN) return
      const file = join(resolve(options.dir ?? this.environment.config.build.outDir), 'robots.txt')
      writeFileSync(file, robotsFor(readFileSync(file, 'utf8'), origin))
    },
  }
}

export function prerender(origin = PRODUCTION_ORIGIN): Plugin {
  return {
    name: 'prerender',
    apply: 'build',
    async writeBundle(options) {
      if (this.environment.name !== 'client') return
      if (process.env.PRERENDER === '0') {
        this.warn('PRERENDER=0: the public pages are not prerendered')
        return
      }
      const dir = options.dir ?? this.environment.config.build.outDir
      const pages = await renderPages(resolve(dir), origin)
      for (const line of pages) this.environment.logger.info(line)
    },
  }
}

const CHROME_PATHS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
]

function findChrome(): string {
  const found = [process.env.CHROME_PATH, ...CHROME_PATHS].find((path) => path && existsSync(path))
  if (!found) {
    throw new Error(
      'prerender: no Chrome found. Set CHROME_PATH, or PRERENDER=0 to build without prerendering.',
    )
  }
  return found
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
}

/** The built client, as the Worker's assets would serve it (SPA fallback to the original shell). */
function serve(dir: string, shell: string): Promise<Server> {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? '/', 'http://x').pathname)
    // No service worker while prerendering: once it controls a later page it fetches
    // that page's game images itself, past the request filter, and the page never goes idle.
    if (path === '/sw.js') {
      response.writeHead(404)
      response.end()
      return
    }
    if (path.startsWith('/api/')) {
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end('{"error":"unauthorized"}')
      return
    }
    const file = join(dir, path)
    if (file.startsWith(dir + sep) && existsSync(file) && statSync(file).isFile()) {
      response.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      })
      response.end(readFileSync(file))
      return
    }
    response.writeHead(200, { 'content-type': TYPES['.html'] })
    response.end(shell)
  })
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)))
}

/**
 * The page at `path`, rendered and quiet. A stall (a request Chrome never ends) is tried
 * once more in a new tab, and the error names what was still open; a page that throws
 * fails at once: that is our bug, not the runner's.
 */
async function openPage(browser: Browser, origin: string, path: string): Promise<Page> {
  for (let attempt = 1; ; attempt++) {
    const page = await browser.newPage()
    const open = new Set<string>()
    const errors: string[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      const local = url.origin === origin && !/\.(mp4|webm)$/.test(url.pathname)
      if (local) open.add(request.url())
      void (local ? request.continue() : request.abort())
    })
    page.on('requestfinished', (request) => open.delete(request.url()))
    page.on('requestfailed', (request) => open.delete(request.url()))
    page.on('pageerror', (error) => errors.push(String(error)))
    try {
      await page.setViewport({ width: 1366, height: 900 })
      await page.setRequestInterception(true)
      // The same HTML from every machine: the light theme, and no first-visit dialog.
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }])
      await page.evaluateOnNewDocument(
        (key: string, version: number) => localStorage.setItem(key, JSON.stringify(version)),
        `gdt:${MAP_HELP_KEY}`,
        MAP_HELP_VERSION,
      )
      await page.goto(origin + path, { waitUntil: 'domcontentloaded', timeout: 30_000 })
      await page.waitForFunction(
        (expected: string) =>
          location.pathname === expected &&
          (document.getElementById('app')?.childElementCount ?? 0) > 0 &&
          document.querySelector('main h1, h1') !== null,
        { timeout: 30_000 },
        path,
      )
      await page.waitForNetworkIdle({ idleTime: 500, timeout: 30_000 })
    } catch (error) {
      await page.close()
      if (errors.length === 0 && attempt < 2) {
        console.warn(`prerender ${path}: ${String(error)}; trying once more`)
        continue
      }
      const waiting = [...open].slice(0, 5).join(', ') || 'none'
      throw new Error(
        `prerender ${path}: ${[String(error), ...errors].join('; ')} (requests open: ${waiting})`,
        { cause: error },
      )
    }
    if (errors.length) throw new Error(`prerender ${path}: ${errors.join('; ')}`)
    return page
  }
}

async function renderPages(dir: string, siteOrigin: string): Promise<string[]> {
  const shellFile = join(dir, 'index.html')
  const shell = readFileSync(shellFile, 'utf8')
  const server = await serve(dir, shell)
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const { launch } = await import('puppeteer-core')
  const browser = await launch({
    executablePath: findChrome(),
    headless: true,
    // GitHub's Ubuntu runners refuse the sandbox; only our own build is loaded.
    args: ['--no-sandbox', '--lang=en-US', '--mute-audio'],
  })
  const written: { file: string; html: string }[] = []
  const report: string[] = []
  try {
    for (const target of INDEXED_PAGES) {
      const page = await openPage(browser, origin, target.path)
      const rendered = await page.evaluate(() => {
        const app = document.getElementById('app')!.cloneNode(true) as HTMLElement
        // A video in the HTML would start loading before the app decides to.
        for (const video of app.querySelectorAll('video')) {
          video.removeAttribute('src')
          video.removeAttribute('autoplay')
          video.setAttribute('preload', 'none')
          for (const source of video.querySelectorAll('source')) source.remove()
        }
        // The loaded mark is the app's (lib/image-loading.ts), not the HTML's.
        for (const image of app.querySelectorAll('img[data-loaded]')) {
          image.removeAttribute('data-loaded')
        }
        return {
          html: app.innerHTML,
          title: document.title,
          description:
            document.querySelector<HTMLMetaElement>('meta[name="description"]')?.content ?? '',
          styles: [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
            // Vite adds a chunk's sheet by its full address: keep our own, as paths.
            .map((link) => new URL(link.href, location.href))
            .filter((url) => url.origin === location.origin)
            .map((url) => url.pathname),
        }
      })
      await page.close()
      const result: RenderedPage = {
        path: target.path,
        canonical: canonicalUrl(target.path, siteOrigin) ?? '',
        ...rendered,
      }
      if (!result.canonical || !result.title || !result.description) {
        throw new Error(`prerender ${target.path}: no title, description or canonical address`)
      }
      written.push({ file: join(dir, target.file), html: injectPrerender(shell, result) })
      report.push(
        `prerendered ${target.path} → ${target.file} (${Math.round(result.html.length / 1024)} KB): ${result.title}`,
      )
    }
  } finally {
    await browser.close()
    await new Promise((done) => server.close(done))
  }
  // Written last: every page renders against the untouched shell.
  for (const { file, html } of written) {
    // A page under a folder nothing else fills (fun/wheel.html) needs the folder.
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, html)
  }
  return report
}
