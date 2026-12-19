import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { z } from 'zod'

/**
 * An error the client is meant to see: rendered as `{ error: { code, message } }`,
 * with `headers` (e.g. Retry-After) on the response.
 */
export class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
    readonly issues?: { path: string; message: string }[],
    readonly headers?: Record<string, string>,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export const notFound = (what = 'Resource') => new ApiError(404, 'not_found', `${what} not found`)

export function errorBody(error: ApiError) {
  return {
    error: {
      code: error.code,
      message: error.message,
      ...(error.issues ? { issues: error.issues } : {}),
    },
  }
}

/** A JSON body's size at most, unless its route says otherwise. */
export const JSON_BODY_LIMIT = 1024 * 1024

/** Validation problems an answer lists at most: a bad list of 5,000 ids needs no 5,000 lines. */
const MAX_ISSUES = 20

const tooLargeBody = () => new ApiError(413, 'too_large', 'The request body is too large')

/**
 * A stream's bytes, refused as soon as they pass `max`: `Content-Length` is
 * only a claim (a chunked body has none, a gzip one tells its packed size).
 */
export async function readBytes(
  stream: ReadableStream<Uint8Array>,
  max: number,
  tooLarge: () => ApiError = tooLargeBody,
): Promise<Uint8Array> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > max) {
      await reader.cancel()
      throw tooLarge()
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.length
  }
  return bytes
}

/** The request's body, at most `max` bytes (413 `too_large`); empty when there is none. */
export async function readBody(c: Context, max: number): Promise<Uint8Array> {
  if (Number(c.req.header('content-length') ?? 0) > max) throw tooLargeBody()
  const { body } = c.req.raw
  return body ? readBytes(body, max) : new Uint8Array()
}

/** The request's JSON, at most `max` bytes; 400 `invalid_json` when it is not JSON. */
export async function readJson(c: Context, max = JSON_BODY_LIMIT): Promise<unknown> {
  const bytes = await readBody(c, max)
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new ApiError(400, 'invalid_json', 'Request body must be JSON')
  }
}

/** Parses and validates a JSON body, turning schema failures into a 400. */
export async function parseJson<S extends z.ZodType>(
  c: Context,
  schema: S,
  max = JSON_BODY_LIMIT,
): Promise<z.output<S>> {
  return validate(schema, await readJson(c, max))
}

/** A schema failure's problems, as answers list them. */
export const issuesOf = (error: z.ZodError): { path: string; message: string }[] =>
  error.issues
    .slice(0, MAX_ISSUES)
    .map((issue) => ({ path: issue.path.join('.'), message: issue.message }))

export function validate<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw new ApiError(400, 'invalid_request', 'Request failed validation', issuesOf(result.error))
  }
  return result.data
}

/** Positive integer route parameter, else 404 (an invalid id names nothing). */
export function idParam(c: Context, name: string): number {
  const value = Number(c.req.param(name))
  if (!Number.isSafeInteger(value) || value <= 0) throw notFound()
  return value
}

export function clientIp(c: Context): string {
  return c.req.header('cf-connecting-ip') ?? 'local'
}

/**
 * Applies a Workers rate limiter. The binding is optional so a missing one
 * (e.g. an environment without it) degrades to no limiting rather than errors.
 */
export async function rateLimit(limiter: RateLimit | undefined, key: string): Promise<void> {
  if (!limiter) return
  const { success } = await limiter.limit({ key })
  if (!success) throw new ApiError(429, 'rate_limited', 'Too many requests, slow down')
}

/** True when a (possibly wrapped) D1 error is a UNIQUE violation, optionally on `table`. */
export function isUniqueViolation(error: unknown, table = ''): boolean {
  for (let e: unknown = error; e; e = (e as { cause?: unknown }).cause) {
    const message = e instanceof Error ? e.message : String(e)
    if (message.includes(`UNIQUE constraint failed: ${table}`)) return true
  }
  return false
}
