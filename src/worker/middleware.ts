// Checks that run before a route: Origin on writes, and the session.
import { getCookie } from 'hono/cookie'
import { createMiddleware } from 'hono/factory'
import { sessionContext, tokenHashOf } from './auth'
import type { Role } from '../shared/api'
import type { AppEnv } from './env'
import { apiError } from './errors'

/**
 * The __Host- prefix makes browsers refuse the cookie unless it is Secure, has Path=/ and no Domain, so
 * another subdomain cannot plant one.
 */
export const SESSION_COOKIE = '__Host-session'

/** Writes are accepted only from the app's own pages. /api/health takes no write at all. */
export const sameOrigin = createMiddleware<AppEnv>(async (c, next) => {
  const reads = ['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)
  if (!reads && c.req.path !== '/api/health' && c.req.header('origin') !== new URL(c.req.url).origin) {
    return apiError(c, 'forbidden_origin')
  }
  await next()
})

/**
 * Requires a live session and puts its context on the request. A temporary password is refused unless
 * the route says otherwise, so a new route is closed to it by default.
 */
export function requireSession(options: { allowTemporary?: boolean } = {}) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const tokenHash = await tokenHashOf(getCookie(c, SESSION_COOKIE))
    const ctx = tokenHash && (await sessionContext(c.env.DB, tokenHash, c.var.now))
    if (!tokenHash || !ctx) return apiError(c, 'unauthorized')
    if (ctx.mustChangePassword && !options.allowTemporary) return apiError(c, 'password_change_required')
    c.set('ctx', ctx)
    c.set('tokenHash', tokenHash)
    await next()
  })
}

/** Goes after requireSession. */
export function requireRole(role: Role) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (c.var.ctx.role !== role) return apiError(c, 'forbidden')
    await next()
  })
}
