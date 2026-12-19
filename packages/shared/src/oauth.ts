/**
 * Sign-in providers (OAuth). Each is on only while the Worker has its client
 * id and secret; `GET /api/auth/oauth/providers` says which.
 */
export const OAUTH_PROVIDERS = ['discord', 'google'] as const
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number]

export const OAUTH_PROVIDER_LABELS: Record<OAuthProvider, string> = {
  discord: 'Discord',
  google: 'Google',
}

/**
 * Where a sign-in may land afterwards: a path inside the app, or irminsul's
 * consent page (/link), printable ASCII only.
 */
export const isAppPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  // /link carries irminsul's query, its PC name percent-encoded (up to ~600).
  value.length <= 2048 &&
  /^\/(?:app|link)(?:[/?#][!-~]*)?$/.test(value)
