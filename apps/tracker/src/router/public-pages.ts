/**
 * The pages search engines should read: open signed out, prerendered to static
 * HTML at build (vite.config.ts `prerender`) and listed in /sitemap.xml. Plain
 * data, so the build reads it too; a test checks each is a public route.
 * A new public page (the demo, a guide) is added here.
 */
export interface IndexedPage {
  /** The route's path, as the router has it. */
  path: string
  /** The prerendered file under the client build: `/` is index.html, the rest `<path>.html` (served at the path itself). */
  file: string
  /** Sitemap hints. */
  changefreq: 'daily' | 'weekly' | 'monthly'
  priority: number
}

declare const __SITE_ORIGIN__: string | undefined

/**
 * The site's origin: teyvat.me, or a self-host's SITE_URL as the build had it
 * (vite.config.ts `define`, build/site-origin.ts). The build's own Node code
 * passes its origin in instead.
 */
export const SITE_ORIGIN: string =
  typeof __SITE_ORIGIN__ === 'string' ? __SITE_ORIGIN__ : 'https://teyvat.me'

export const INDEXED_PAGES: readonly IndexedPage[] = [
  { path: '/', file: 'index.html', changefreq: 'weekly', priority: 1 },
  { path: '/developers', file: 'developers.html', changefreq: 'monthly', priority: 0.6 },
  { path: '/developers/api', file: 'developers/api.html', changefreq: 'monthly', priority: 0.5 },
  { path: '/privacy', file: 'privacy.html', changefreq: 'monthly', priority: 0.5 },
  { path: '/fun', file: 'fun.html', changefreq: 'weekly', priority: 0.7 },
  {
    path: '/fun/team-randomizer',
    file: 'fun/team-randomizer.html',
    changefreq: 'weekly',
    priority: 0.7,
  },
  {
    path: '/fun/boss-randomizer',
    file: 'fun/boss-randomizer.html',
    changefreq: 'weekly',
    priority: 0.6,
  },
  {
    path: '/fun/challenge-cards',
    file: 'fun/challenge-cards.html',
    changefreq: 'monthly',
    priority: 0.6,
  },
  { path: '/fun/wheel', file: 'fun/wheel.html', changefreq: 'monthly', priority: 0.6 },
  { path: '/map', file: 'map.html', changefreq: 'weekly', priority: 0.7 },
]

/** The page's canonical address, or null for a page crawlers shouldn't index. */
export function canonicalUrl(path: string, origin = SITE_ORIGIN): string | null {
  const bare = path.length > 1 ? path.replace(/\/+$/, '') : path
  return INDEXED_PAGES.some((page) => page.path === bare) ? origin + bare : null
}

/** /sitemap.xml: every indexed page, dated by the build. */
export function sitemapXml(
  lastmod: string,
  pages: readonly IndexedPage[] = INDEXED_PAGES,
  origin = SITE_ORIGIN,
): string {
  const urls = pages.map(
    (page) =>
      `  <url>\n    <loc>${origin}${page.path}</loc>\n    <lastmod>${lastmod}</lastmod>\n` +
      `    <changefreq>${page.changefreq}</changefreq>\n    <priority>${page.priority.toFixed(1)}</priority>\n  </url>`,
  )
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    `${urls.join('\n')}\n</urlset>\n`
  )
}
