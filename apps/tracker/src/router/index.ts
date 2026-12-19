import type { InspectView, PermissionNode } from '@gdt/shared'
import { nextTick } from 'vue'
import {
  createRouter,
  createWebHistory,
  type RouteLocationNormalized,
  type RouteLocationRaw,
  type RouteMeta,
} from 'vue-router'
import { loadSignInOptions } from '@/components/oauth/oauth'
import { keepPast, takeLeaving } from '@/data/time-travel'
import type { PageKey } from '@/components/shell/nav'
import { setPublicPage } from '@/lib/theme'
import { rememberLast, useAccounts } from '@/stores/accounts'
import { useSession } from '@/stores/session'
import { installDocumentMeta } from './document-meta'
import { setAppRouter } from './instance'
import { installLinkPrefetch } from './prefetch'

declare module 'vue-router' {
  interface RouteMeta {
    /** Requires a signed-in user; the app shell wraps it. */
    auth?: boolean
    /** Only for signed-out visitors (login, register). */
    guest?: boolean
    /** A public page (landing, AuthFrame): the whole document is dark while it shows. */
    public?: boolean
    /** A public page that follows the site's theme instead of being held dark (/privacy). */
    themed?: true
    /** The page's title: a key of the `shell.page` messages (top bar and tab title). */
    title?: PageKey
    /** A staff node the page needs: without it the page is Not found (the Worker 404s too). */
    permission?: PermissionNode
    /** A staff page: the sidebar lists the staff pages. */
    staff?: boolean
    /** Inspect: which page of someone's account (logged when opened). */
    inspect?: InspectView
    /** The public demo account's pages (/demo, DemoLayout): open to anyone. */
    demo?: true
    /** Guest mode's pages (/guest, GuestLayout): the account kept in this browser, open to anyone. */
    local?: true
    /**
     * A page whose content runs long (lists, grids, history): the shell leaves about 30% of the
     * screen empty after it, so its last row can be scrolled up to mid-screen. `'param'`: only
     * when the route has a param of that name (Collections' tabs, not its hub).
     */
    long?: true | { param: string }
    /** A page that fills the window under the app bar (the map): no content column, no time travel. */
    fill?: true
  }
}

/** Collections' tabs and the wish banners' pages, for the owner's routes and Inspect's alike. */
const COLLECTION_TAB_PATTERN =
  'achievements|world|spincrystals|anecdotes|archive|handbook|living-beings|local-legends|lunar-arcana|tcg|recipes|crafting|wardrobe|namecards|hangouts|blueprints|music|aranara'
const WISH_BANNER_PATTERN = 'character|weapon|standard|chronicled|beginners'
// data/endgame.ts ENDGAME_MODES (kept here: the router is startup code, the data module isn't).
const ENDGAME_MODE_PATTERN = 'abyss|theater|stygian'

/** The account an old in-app Fun link named: `/fun` shows it once the list is in (the guard below). */
let funAccount: number | null = null

/** `/fun`, or one of its pages; a slug no page has ends on the hub (the `/fun/:page(.*)` redirect). */
const funPath = (page: unknown) => (typeof page === 'string' && page ? `/fun/${page}` : '/fun')

const account = (
  path: string,
  name: string,
  title: PageKey,
  load: () => Promise<unknown>,
  long?: RouteMeta['long'],
) => ({
  path,
  name,
  component: load,
  meta: { auth: true, title, long },
})

const staffPage = (
  path: string,
  name: string,
  title: PageKey,
  permission: PermissionNode,
  load: () => Promise<unknown>,
) => ({ path, name, component: load, meta: { auth: true, staff: true, title, permission } })

/** A page of the public demo account (`demo-<name>`, the owner's view under DemoLayout). */
const demoPage = (
  path: string,
  name: string,
  title: PageKey,
  load: () => Promise<unknown>,
  long?: RouteMeta['long'],
) => ({ path, name: `demo-${name}`, component: load, meta: { demo: true as const, title, long } })

/** A page of guest mode (`guest-<name>`, the owner's view under GuestLayout). */
const guestPage = (
  path: string,
  name: string,
  title: PageKey,
  load: () => Promise<unknown>,
  long?: RouteMeta['long'],
) => ({ path, name: `guest-${name}`, component: load, meta: { local: true as const, title, long } })

/** Inspect's pages that are the owner's long pages (RouteMeta `long`). */
const LONG_INSPECT = new Set<InspectView>([
  'characters',
  'weapons',
  'artifacts',
  'materials',
  'snapshots',
])

/** Someone's account page, read-only, under Inspect (the owner's views, reused). */
const inspectPage = (
  view: InspectView,
  title: PageKey,
  load: () => Promise<unknown>,
  { path = view as string, name = view as string } = {},
) => ({
  path,
  name: `staff-inspect-${name}`,
  component: load,
  meta: {
    auth: true,
    staff: true,
    title,
    permission: 'data.inspect' as const,
    inspect: view,
    long: LONG_INSPECT.has(view) ? (true as const) : undefined,
  },
})

/**
 * The email pages while the email features are paused: back to sign-in. A
 * reset link with its token still opens (admins hand those out).
 */
async function emailPage(to: RouteLocationNormalized) {
  if (to.name === 'reset-password' && typeof to.query.token === 'string' && to.query.token) {
    return true
  }
  return (await loadSignInOptions()).emailFeatures ? true : { name: 'login' }
}

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  // Arriving on another page with a #hash (/developers#gi_tasks) goes to that element.
  scrollBehavior: (to, from, saved) =>
    saved ??
    (to.path !== from.path ? (to.hash ? { el: to.hash, top: 16 } : { top: 0 }) : undefined),
  routes: [
    {
      path: '/',
      name: 'landing',
      component: () => import('@/views/LandingView.vue'),
      meta: { public: true },
    },
    // The export format and the upload API, for developers (public, dark).
    {
      path: '/developers',
      name: 'developers',
      component: () => import('@/views/DevelopersView.vue'),
      meta: { public: true, title: 'leyline' },
    },
    // The public API's reference (docs/plans/public-api.md §9; public, dark).
    {
      path: '/developers/api',
      name: 'developers-api',
      component: () => import('@/views/DevelopersApiView.vue'),
      meta: { public: true, title: 'developersApi' },
    },
    // What the site keeps, for how long, who sees it and how to delete it (public, follows the theme).
    {
      path: '/privacy',
      name: 'privacy',
      component: () => import('@/views/PrivacyView.vue'),
      meta: { public: true, themed: true, title: 'privacy' },
    },
    // Fun for anyone, signed out too (docs/plans/fun.md, 2026-11-28; public,
    // follows the theme): the hub and one route per page of
    // components/fun/pages.ts (a test checks each has one, with its own title).
    {
      path: '/fun',
      name: 'fun-public',
      component: () => import('@/views/FunPublicView.vue'),
      meta: { public: true, themed: true, title: 'funHub' },
    },
    {
      path: '/fun/team-randomizer',
      name: 'fun-public-team-randomizer',
      component: () => import('@/views/FunPublicView.vue'),
      meta: { public: true, themed: true, title: 'randomizer' },
    },
    {
      path: '/fun/boss-randomizer',
      name: 'fun-public-boss-randomizer',
      component: () => import('@/views/FunPublicView.vue'),
      meta: { public: true, themed: true, title: 'bossRandomizer' },
    },
    {
      path: '/fun/challenge-cards',
      name: 'fun-public-challenge-cards',
      component: () => import('@/views/FunPublicView.vue'),
      meta: { public: true, themed: true, title: 'challengeCards' },
    },
    {
      path: '/fun/wheel',
      name: 'fun-public-wheel',
      component: () => import('@/views/FunPublicView.vue'),
      meta: { public: true, themed: true, title: 'wheel' },
    },
    // A slug no page has (an old link): the hub.
    { path: '/fun/:page(.*)', redirect: '/fun' },
    // The old public randomizer's address.
    { path: '/randomizer', redirect: '/fun/team-randomizer' },
    // The interactive map for anyone, signed out too (docs/plans/interactive-map.md,
    // phase 1; design E): built like Fun, inside the app's frame when signed in.
    // `?m=<map id>` picks the map, `?p=<point id>` opens a point.
    {
      path: '/map',
      name: 'map-public',
      component: () => import('@/views/MapPublicView.vue'),
      meta: { public: true, themed: true, title: 'map', fill: true },
    },
    {
      path: '/login',
      name: 'login',
      component: () => import('@/views/LoginView.vue'),
      meta: { guest: true, public: true, title: 'signIn' },
    },
    {
      path: '/register',
      name: 'register',
      component: () => import('@/views/RegisterView.vue'),
      meta: { guest: true, public: true, title: 'createAccount' },
    },
    // Back from Discord / Google with an account no user has linked yet.
    {
      path: '/oauth',
      name: 'oauth-continue',
      component: () => import('@/views/OAuthContinueView.vue'),
      meta: { guest: true, public: true, title: 'continue' },
    },
    // irminsul's "Sign in with the tracker" (README "Sign in from irminsul"):
    // signed out, sign-in comes first and returns here (`?next=`).
    {
      path: '/link',
      name: 'link',
      component: () => import('@/views/LinkView.vue'),
      meta: { auth: true, public: true, title: 'linkIrminsul' },
    },
    // Account recovery: open signed in or not (links arrive by email, or from
    // an admin). While email is paused, only a reset link with a token opens.
    {
      path: '/forgot-password',
      name: 'forgot-password',
      component: () => import('@/views/ForgotPasswordView.vue'),
      meta: { public: true, title: 'resetPassword' },
      beforeEnter: emailPage,
    },
    {
      path: '/reset-password',
      name: 'reset-password',
      component: () => import('@/views/ResetPasswordView.vue'),
      meta: { public: true, title: 'newPassword' },
      beforeEnter: emailPage,
    },
    {
      path: '/verify-email',
      name: 'verify-email',
      component: () => import('@/views/VerifyEmailView.vue'),
      meta: { public: true, title: 'confirmEmail' },
      beforeEnter: emailPage,
    },
    {
      path: '/app',
      component: () => import('@/views/app/AppLayout.vue'),
      meta: { auth: true },
      children: [
        {
          path: '',
          name: 'home',
          component: () => import('@/views/app/HomeView.vue'),
          meta: { auth: true, title: 'accounts' },
        },
        // Pages that existed briefly; old links land on their replacements.
        { path: 'accounts', redirect: { name: 'home' } },
        {
          path: 'accounts/new',
          name: 'account-new',
          component: () => import('@/views/app/NewAccountView.vue'),
          meta: { auth: true, title: 'addAccount' },
        },
        {
          path: 'settings',
          name: 'settings',
          component: () => import('@/views/app/SettingsView.vue'),
          meta: { auth: true, title: 'settings' },
          beforeEnter: (to) =>
            to.hash === '#devices' || to.query.device !== undefined
              ? { name: 'settings-devices', query: to.query, replace: true }
              : true,
        },
        // Irminsul's Configure button (README "Sign in from irminsul") opens
        // `?device=<sid>`; shipped builds still open it on Settings, as
        // `/app/settings?device=<sid>#devices`.
        {
          path: 'settings/devices',
          name: 'settings-devices',
          component: () => import('@/views/app/DevicesView.vue'),
          meta: { auth: true, title: 'devices' },
        },
        {
          path: 'staff',
          // Its text first: no staff page shows a raw key.
          component: async () => {
            const { loadStaffMessages } = await import('@/i18n/staff')
            const [layout] = await Promise.all([
              import('@/views/staff/StaffLayout.vue'),
              loadStaffMessages(),
            ])
            return layout
          },
          meta: { auth: true, staff: true, permission: 'staff.view' },
          children: [
            staffPage(
              '',
              'staff-overview',
              'overview',
              'staff.view',
              () => import('@/views/staff/StaffOverviewView.vue'),
            ),
            staffPage(
              'metrics',
              'staff-metrics',
              'metrics',
              'site.metrics',
              () => import('@/views/staff/StaffMetricsView.vue'),
            ),
            staffPage(
              'insights',
              'staff-insights',
              'insights',
              'site.metrics',
              () => import('@/views/staff/StaffInsightsView.vue'),
            ),
            staffPage(
              'users',
              'staff-users',
              'users',
              'users.view',
              () => import('@/views/staff/StaffUsersView.vue'),
            ),
            staffPage(
              'users/:userId(\\d+)',
              'staff-user',
              'user',
              'users.view',
              () => import('@/views/staff/StaffUserView.vue'),
            ),
            staffPage(
              'storage',
              'staff-storage',
              'storage',
              'data.storage',
              () => import('@/views/staff/StaffStorageView.vue'),
            ),
            staffPage(
              'roles',
              'staff-roles',
              'roles',
              'roles.manage',
              () => import('@/views/staff/StaffRolesView.vue'),
            ),
            staffPage(
              'comments',
              'staff-comments',
              'staffComments',
              'map.comments',
              () => import('@/views/staff/StaffCommentsView.vue'),
            ),
            staffPage(
              'audit',
              'staff-audit',
              'audit',
              'audit.view',
              () => import('@/views/staff/StaffAuditView.vue'),
            ),
            {
              path: 'inspect/:accountId(\\d+)',
              component: () => import('@/views/staff/StaffInspectLayout.vue'),
              meta: { auth: true, staff: true, permission: 'data.inspect' },
              // The owner's pages in the owner's order (nav.ts ACCOUNT_SECTIONS).
              children: [
                inspectPage(
                  'overview',
                  'overview',
                  () => import('@/views/account/OverviewView.vue'),
                  { path: '' },
                ),
                inspectPage(
                  'characters',
                  'characters',
                  () => import('@/views/account/CharactersView.vue'),
                ),
                inspectPage('weapons', 'weapons', () => import('@/views/account/WeaponsView.vue')),
                inspectPage(
                  'artifacts',
                  'artifacts',
                  () => import('@/views/account/ArtifactsView.vue'),
                ),
                inspectPage(
                  'materials',
                  'materials',
                  () => import('@/views/account/MaterialsView.vue'),
                ),
                inspectPage('planner', 'planner', () => import('@/views/account/PlannerView.vue')),
                inspectPage(
                  'collections',
                  'collections',
                  () => import('@/views/account/CollectionsView.vue'),
                  { path: `collections/:tab(${COLLECTION_TAB_PATTERN})?` },
                ),
                inspectPage(
                  'wishes',
                  'wishHistory',
                  () => import('@/views/account/WishesView.vue'),
                ),
                inspectPage(
                  'wishes',
                  'wishHistory',
                  () => import('@/views/account/WishBannerView.vue'),
                  { path: `wishes/:banner(${WISH_BANNER_PATTERN})`, name: 'wishes-banner' },
                ),
                inspectPage(
                  'snapshots',
                  'snapshots',
                  () => import('@/views/account/SnapshotsView.vue'),
                ),
              ],
            },
          ],
        },
        {
          path: 'a/:accountId(\\d+)',
          component: () => import('@/views/account/AccountLayout.vue'),
          meta: { auth: true },
          children: [
            account(
              '',
              'account-overview',
              'overview',
              () => import('@/views/account/OverviewView.vue'),
            ),
            // Folded into Overview (its monthly analysis is there now).
            { path: 'progression', redirect: { name: 'account-overview' } },
            account(
              'characters',
              'account-characters',
              'characters',
              () => import('@/views/account/CharactersView.vue'),
              true,
            ),
            account(
              'weapons',
              'account-weapons',
              'weapons',
              () => import('@/views/account/WeaponsView.vue'),
              true,
            ),
            account(
              'artifacts',
              'account-artifacts',
              'artifacts',
              () => import('@/views/account/ArtifactsView.vue'),
              true,
            ),
            account(
              'materials',
              'account-materials',
              'materials',
              () => import('@/views/account/MaterialsView.vue'),
              true,
            ),
            account(
              'planner',
              'account-planner',
              'planner',
              () => import('@/views/account/PlannerView.vue'),
              true,
            ),
            // A tab of Collections now (2026-10-27), with the others' back button.
            {
              path: 'achievements',
              redirect: (to) => ({
                name: 'account-collections',
                params: { ...to.params, tab: 'achievements' },
              }),
            },
            // A tab of Collections now.
            {
              path: 'anecdotes',
              redirect: (to) => ({
                name: 'account-collections',
                params: { ...to.params, tab: 'anecdotes' },
              }),
            },
            // The Events tab is gone (2026-10-27): old links open the hub.
            {
              path: 'collections/events',
              redirect: (to) => ({ name: 'account-collections', params: to.params }),
            },
            account(
              `collections/:tab(${COLLECTION_TAB_PATTERN})?`,
              'account-collections',
              'collections',
              () => import('@/views/account/CollectionsView.vue'),
              { param: 'tab' },
            ),
            account(
              `endgame/:mode(${ENDGAME_MODE_PATTERN})?/:season(\\d+)?`,
              'account-endgame',
              'endgame',
              () => import('@/views/account/EndgameView.vue'),
              true,
            ),
            // Fun moved to `/fun` (one address for everyone, 2026-11-29): old links
            // land there, over the account they named.
            {
              path: 'fun/:page?',
              name: 'account-fun',
              redirect: (to) => {
                funAccount = Number(to.params.accountId)
                return { path: funPath(to.params.page), hash: to.hash, query: {} }
              },
            },
            account(
              'wishes',
              'account-wishes',
              'wishHistory',
              () => import('@/views/account/WishesView.vue'),
              true,
            ),
            account(
              `wishes/:banner(${WISH_BANNER_PATTERN})`,
              'account-wishes-banner',
              'wishHistory',
              () => import('@/views/account/WishBannerView.vue'),
              true,
            ),
            account(
              'snapshots',
              'account-snapshots',
              'snapshots',
              () => import('@/views/account/SnapshotsView.vue'),
              true,
            ),
            { path: 'export', redirect: { name: 'account-snapshots' } },
            account(
              'import',
              'account-import',
              'import',
              () => import('@/views/account/ImportView.vue'),
            ),
            account(
              'settings',
              'account-settings',
              'accountSettings',
              () => import('@/views/account/AccountSettingsView.vue'),
            ),
          ],
        },
      ],
    },
    // The public demo (docs/plans/open-site.md §2): the account pages of one
    // made-up account, signed in or not; the owner's Manage and Import aren't here.
    {
      path: '/demo',
      component: () => import('@/views/demo/DemoLayout.vue'),
      meta: { demo: true },
      children: [
        demoPage('', 'overview', 'overview', () => import('@/views/account/OverviewView.vue')),
        demoPage(
          'characters',
          'characters',
          'characters',
          () => import('@/views/account/CharactersView.vue'),
          true,
        ),
        demoPage(
          'weapons',
          'weapons',
          'weapons',
          () => import('@/views/account/WeaponsView.vue'),
          true,
        ),
        demoPage(
          'artifacts',
          'artifacts',
          'artifacts',
          () => import('@/views/account/ArtifactsView.vue'),
          true,
        ),
        demoPage(
          'materials',
          'materials',
          'materials',
          () => import('@/views/account/MaterialsView.vue'),
          true,
        ),
        demoPage(
          'planner',
          'planner',
          'planner',
          () => import('@/views/account/PlannerView.vue'),
          true,
        ),
        demoPage(
          `collections/:tab(${COLLECTION_TAB_PATTERN})?`,
          'collections',
          'collections',
          () => import('@/views/account/CollectionsView.vue'),
          { param: 'tab' },
        ),
        demoPage(
          `endgame/:mode(${ENDGAME_MODE_PATTERN})?/:season(\\d+)?`,
          'endgame',
          'endgame',
          () => import('@/views/account/EndgameView.vue'),
          true,
        ),
        // The demo's Fun is `/fun` too.
        {
          path: 'fun/:page?',
          name: 'demo-fun',
          redirect: (to) => ({ path: funPath(to.params.page), hash: to.hash, query: {} }),
        },
        demoPage(
          'wishes',
          'wishes',
          'wishHistory',
          () => import('@/views/account/WishesView.vue'),
          true,
        ),
        demoPage(
          `wishes/:banner(${WISH_BANNER_PATTERN})`,
          'wishes-banner',
          'wishHistory',
          () => import('@/views/account/WishBannerView.vue'),
          true,
        ),
        demoPage(
          'snapshots',
          'snapshots',
          'snapshots',
          () => import('@/views/account/SnapshotsView.vue'),
          true,
        ),
      ],
    },
    // Guest mode (docs/plans/open-site.md §4): one account kept in this
    // browser only, signed in or not; its pages answer from IndexedDB.
    {
      path: '/guest',
      component: () => import('@/views/guest/GuestLayout.vue'),
      meta: { local: true },
      children: [
        guestPage('', 'overview', 'overview', () => import('@/views/account/OverviewView.vue')),
        guestPage(
          'characters',
          'characters',
          'characters',
          () => import('@/views/account/CharactersView.vue'),
          true,
        ),
        guestPage(
          'weapons',
          'weapons',
          'weapons',
          () => import('@/views/account/WeaponsView.vue'),
          true,
        ),
        guestPage(
          'artifacts',
          'artifacts',
          'artifacts',
          () => import('@/views/account/ArtifactsView.vue'),
          true,
        ),
        guestPage(
          'materials',
          'materials',
          'materials',
          () => import('@/views/account/MaterialsView.vue'),
          true,
        ),
        guestPage(
          'planner',
          'planner',
          'planner',
          () => import('@/views/account/PlannerView.vue'),
          true,
        ),
        guestPage(
          `collections/:tab(${COLLECTION_TAB_PATTERN})?`,
          'collections',
          'collections',
          () => import('@/views/account/CollectionsView.vue'),
          { param: 'tab' },
        ),
        guestPage(
          `endgame/:mode(${ENDGAME_MODE_PATTERN})?/:season(\\d+)?`,
          'endgame',
          'endgame',
          () => import('@/views/account/EndgameView.vue'),
          true,
        ),
        guestPage('fun/:page?', 'fun', 'fun', () => import('@/views/account/FunView.vue'), {
          param: 'page',
        }),
        // The map over the guest account (everyone else's is `/map`).
        {
          ...guestPage('map', 'map', 'map', () => import('@/views/account/MapGuestView.vue')),
          meta: { local: true as const, title: 'map' as const, fill: true as const },
        },
        guestPage(
          'wishes',
          'wishes',
          'wishHistory',
          () => import('@/views/account/WishesView.vue'),
          true,
        ),
        guestPage(
          `wishes/:banner(${WISH_BANNER_PATTERN})`,
          'wishes-banner',
          'wishHistory',
          () => import('@/views/account/WishBannerView.vue'),
          true,
        ),
        guestPage(
          'snapshots',
          'snapshots',
          'snapshots',
          () => import('@/views/account/SnapshotsView.vue'),
          true,
        ),
        guestPage('import', 'import', 'import', () => import('@/views/account/ImportView.vue')),
        guestPage(
          'settings',
          'settings',
          'accountSettings',
          () => import('@/views/account/AccountSettingsView.vue'),
        ),
      ],
    },
    {
      path: '/:pathMatch(.*)*',
      name: 'not-found',
      component: () => import('@/views/NotFoundView.vue'),
      meta: { title: 'notFound' },
    },
  ],
})

/**
 * Opening the app: the page's code and (on an account page this device has
 * seen) its data start loading at once, beside the bootstrap request, rather
 * than one after the other.
 */
let opening = true
function startLoadingAhead(to: RouteLocationNormalized) {
  for (const record of to.matched) {
    const load = record.components?.default
    if (typeof load === 'function') void (load as () => Promise<unknown>)().catch(() => undefined)
  }
  if (to.meta.auth) {
    void import('@/data/boot-prefetch')
      .then((m) => m.prefetchAccountPage(to.path))
      .catch(() => undefined)
  }
}

router.beforeEach(async (to) => {
  const session = useSession()
  if (opening) {
    opening = false
    if (session.status === 'unknown') startLoadingAhead(to)
  }
  // The demo too: its bar offers sign-up, or the user's own accounts.
  // Fun and the map too: signed in, their pages show inside the app's frame.
  // (By name: the nav module is not startup code.)
  const fun = String(to.name ?? '').startsWith('fun-public') || to.name === 'map-public'
  if (
    to.meta.auth ||
    to.meta.guest ||
    to.meta.demo ||
    to.meta.local ||
    fun ||
    to.name === 'landing'
  ) {
    await session.ensureLoaded()
  }

  if (to.meta.auth && session.status !== 'signed-in') {
    return { name: 'login', query: to.fullPath !== '/app' ? { next: to.fullPath } : {} }
  }
  if (to.meta.guest && session.status === 'signed-in') return { name: 'home' }
  // A staff page without its node doesn't exist, as far as this user can tell.
  if (to.matched.some((r) => r.meta.permission && !session.can(r.meta.permission))) {
    return {
      name: 'not-found',
      params: { pathMatch: to.path.slice(1).split('/') },
      query: to.query,
      hash: to.hash,
      replace: true,
    }
  }
  if (to.meta.auth || (fun && session.status === 'signed-in')) await useAccounts().ensureLoaded()
  if (fun && funAccount !== null) {
    if (useAccounts().byId.has(funAccount)) rememberLast(funAccount)
    funAccount = null
  }
})

/**
 * Time travel (data/time-travel.ts): moving between one account's pages stays
 * in the past. A link to another page of the same account (its own, the demo's
 * or the guest's) keeps `?at` unless "Back to now" asked to leave.
 */
router.beforeEach(
  (to, from) => (keepPast(to, from, takeLeaving()) as RouteLocationRaw | null) ?? undefined,
)

/**
 * Moving between pages crossfades the old page into the new one (View
 * Transitions) instead of swapping it at once: the old page stays on screen
 * until the new one has rendered (its code and, when cached, its data are in
 * by then: links load their page's code on hover or touch, AccountLayout
 * preloads the neighbours' and the newest capture), then fades out over it. Not for
 * query changes on one page (filters, an open dialog), nor with reduced
 * motion or without the API.
 */
let finishTransition: (() => void) | null = null
router.beforeResolve((to, from) => {
  if (!from.matched.length || to.path === from.path) return
  if (!('startViewTransition' in document)) return
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  return new Promise<void>((resolve) => {
    const transition = document.startViewTransition(
      () =>
        new Promise<void>((done) => {
          finishTransition = done
          resolve()
        }),
    )
    // A transition skipped or aborted must never hold the navigation.
    transition.ready.catch(() => resolve())
  })
})

router.afterEach((to) => {
  if (finishTransition) {
    const finish = finishTransition
    finishTransition = null
    // The new page renders on the next tick; the fade starts from there.
    void nextTick().then(finish)
  }
  setPublicPage(to.meta.public === true && !to.meta.themed)
  // The tab title, description and preview tags follow the route from here on.
  installDocumentMeta(router)
})

/** After a deploy, an open tab may ask for a chunk that no longer exists: reload once. */
router.onError((error, to) => {
  finishTransition?.()
  finishTransition = null
  const message = String((error as Error)?.message ?? error)
  if (
    !/dynamically imported module|Importing a module script failed|Failed to fetch/i.test(message)
  )
    return
  try {
    const last = Number(sessionStorage.getItem('gdt:chunk-reload') ?? 0)
    if (Date.now() - last < 10_000) return
    sessionStorage.setItem('gdt:chunk-reload', String(Date.now()))
  } catch {
    // Without sessionStorage we cannot rate-limit; reload anyway.
  }
  window.location.assign(to.fullPath)
})

// A page's code loads when a link to it is hovered, focused or touched.
installLinkPrefetch(router)
setAppRouter(router)

export default router
