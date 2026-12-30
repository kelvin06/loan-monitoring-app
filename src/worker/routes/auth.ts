import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { AuthResponse, SignOutResponse } from '../../shared/api'
import { changePassword, describeUser, signIn, tokenHashOf, type Outcome } from '../auth'
import { isUsableSecret } from '../credentials.mjs'
import { deleteSession } from '../data'
import type { AppEnv } from '../env'
import { apiError } from '../errors'
import { sourceOf } from '../lockout'
import { requireSession, SESSION_COOKIE } from '../middleware'

export const auth = new Hono<AppEnv>()

const cookieOptions = { path: '/', httpOnly: true, secure: true, sameSite: 'Lax' } as const

const limit = bodyLimit({ maxSize: 8 * 1024, onError: (c) => apiError(c, 'payload_too_large') })

/**
 * The named string fields of a JSON object body, or null if the request is anything else. A field in
 * `optional` may be left out and is then ''. Other fields are ignored.
 */
async function fields<K extends string, O extends string = never>(
  c: Context,
  names: K[],
  optional: O[] = [],
): Promise<Record<K | O, string> | null> {
  if (!/^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')) return null
  let body: unknown
  try {
    body = JSON.parse(await c.req.text())
  } catch {
    return null
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const found = {} as Record<K | O, string>
  for (const name of [...names, ...optional]) {
    const sent = (body as Record<string, unknown>)[name]
    const value = sent === undefined && (optional as string[]).includes(name) ? '' : sent
    if (typeof value !== 'string') return null
    found[name] = value
  }
  return found
}

/** The secret, or null after saying why in the server log. Without it nothing is read or written. */
function appSecret(c: Context<AppEnv>): string | null {
  if (isUsableSecret(c.env.APP_SECRET)) return c.env.APP_SECRET
  console.error('sign-in is unavailable: APP_SECRET is missing or shorter than 32 characters (see README.md)')
  return null
}

function answer(c: Context<AppEnv>, outcome: Outcome) {
  if (!outcome.ok) return apiError(c, outcome.code)
  setCookie(c, SESSION_COOKIE, outcome.session.token, { ...cookieOptions, maxAge: outcome.session.maxAge })
  return c.json<AuthResponse>({ user: outcome.user })
}

auth.post('/sign-in', limit, async (c) => {
  // Lenders and the admin have no lender code.
  const body = await fields(c, ['email', 'password'], ['lenderCode'])
  if (!body || !body.email.trim() || !body.password) return apiError(c, 'invalid_request')

  const secret = appSecret(c)
  if (!secret) return apiError(c, 'sign_in_unavailable')

  return answer(
    c,
    await signIn(c.env.DB, {
      secret,
      lenderCode: body.lenderCode,
      email: body.email,
      password: body.password,
      source: sourceOf(c.req.raw.headers),
      now: c.var.now,
    }),
  )
})

auth.post('/sign-out', async (c) => {
  const tokenHash = await tokenHashOf(getCookie(c, SESSION_COOKIE))
  if (tokenHash) await deleteSession(c.env.DB, tokenHash)
  deleteCookie(c, SESSION_COOKIE, cookieOptions)
  return c.json<SignOutResponse>({ ok: true })
})

auth.post('/change-password', limit, requireSession({ allowTemporary: true }), async (c) => {
  const body = await fields(c, ['currentPassword', 'newPassword'])
  if (!body || !body.currentPassword || !body.newPassword) return apiError(c, 'invalid_request')

  const secret = appSecret(c)
  if (!secret) return apiError(c, 'sign_in_unavailable')

  return answer(
    c,
    await changePassword(c.env.DB, c.var.ctx, {
      secret,
      tokenHash: c.var.tokenHash,
      currentPassword: body.currentPassword,
      newPassword: body.newPassword,
      source: sourceOf(c.req.raw.headers),
      now: c.var.now,
    }),
  )
})

auth.get('/me', requireSession({ allowTemporary: true }), async (c) =>
  c.json<AuthResponse>({ user: await describeUser(c.env.DB, c.var.ctx) }),
)

for (const [path, allow] of [
  ['/sign-in', 'POST'],
  ['/sign-out', 'POST'],
  ['/change-password', 'POST'],
  ['/me', 'GET, HEAD'],
] as const) {
  auth.all(path, (c) => {
    c.header('Allow', allow)
    return apiError(c, 'method_not_allowed')
  })
}
