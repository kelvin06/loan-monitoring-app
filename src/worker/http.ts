// Reading a request, shared by the routes.
import type { Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { isUsableSecret } from './credentials.mjs'
import type { AppEnv } from './env'
import { apiError } from './errors'
import type { Result } from './rules'

export const limit = bodyLimit({ maxSize: 8 * 1024, onError: (c) => apiError(c, 'payload_too_large') })

/** The object in a JSON request body, or null if the request is anything else. */
export async function jsonObject(c: Context): Promise<Record<string, unknown> | null> {
  if (!/^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')) return null
  let body: unknown
  try {
    body = JSON.parse(await c.req.text())
  } catch {
    return null
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  return body as Record<string, unknown>
}

/**
 * The named string fields of a JSON object body, or null if the request is anything else. A field in
 * `optional` may be left out and is then ''. Other fields are ignored.
 */
export async function fields<K extends string, O extends string = never>(
  c: Context,
  names: K[],
  optional: O[] = [],
): Promise<Record<K | O, string> | null> {
  const body = await jsonObject(c)
  if (!body) return null
  const found = {} as Record<K | O, string>
  for (const name of [...names, ...optional]) {
    const sent = body[name]
    const value = sent === undefined && (optional as string[]).includes(name) ? '' : sent
    if (typeof value !== 'string') return null
    found[name] = value
  }
  return found
}

/** The :id of the path, or null if it cannot be a row's. */
export function pathId(c: Context<AppEnv>): number | null {
  const id = c.req.param('id') ?? ''
  return /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)) ? Number(id) : null
}

/** A service's answer as a response. */
export function answer<T extends object>(c: Context<AppEnv>, result: Result<T>) {
  return result.ok ? c.json(result.data) : apiError(c, result.code, result.message, result.loanId)
}

/** The secret, or null after saying why in the server log. Without it nothing is read or written. */
export function appSecret(c: Context<AppEnv>): string | null {
  if (isUsableSecret(c.env.APP_SECRET)) return c.env.APP_SECRET
  console.error('sign-in is unavailable: APP_SECRET is missing or shorter than 32 characters (see README.md)')
  return null
}
