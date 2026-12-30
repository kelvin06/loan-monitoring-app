import { Hono, type Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { AuthResponse, SignOutResponse } from '../../shared/api'
import { changePassword, describeUser, signIn, tokenHashOf, type Outcome } from '../auth'
import { deleteSession } from '../data'
import type { AppEnv } from '../env'
import { apiError } from '../errors'
import { appSecret, fields, limit } from '../http'
import { sourceOf } from '../lockout'
import { requireSession, SESSION_COOKIE } from '../middleware'

export const auth = new Hono<AppEnv>()

const cookieOptions = { path: '/', httpOnly: true, secure: true, sameSite: 'Lax' } as const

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
