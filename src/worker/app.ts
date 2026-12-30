import { Hono } from 'hono'
import type { AppEnv } from './env'
import { apiError } from './errors'
import { sameOrigin } from './middleware'
import { auth } from './routes/auth'
import { borrowers } from './routes/borrowers'
import { health } from './routes/health'
import { lender, lenders } from './routes/lenders'
import { borrowerLoans, loans } from './routes/loans'
import { my } from './routes/my'
import { settings } from './routes/settings'

const clock = () => Math.floor(Date.now() / 1000)

/** `now` (Unix seconds) is replaced in tests to move time. */
export function createApp({ now = clock }: { now?: () => number } = {}) {
  const app = new Hono<AppEnv>()

  // Outermost, so error answers carry it too.
  app.use('/api/*', async (c, next) => {
    await next()
    c.header('Cache-Control', 'no-store')
  })

  // Hono's onError only receives Error instances; this also covers anything else thrown.
  app.use('*', async (c, next) => {
    try {
      await next()
    } catch (error) {
      console.error('unhandled error', error)
      c.res = apiError(c, 'internal_error')
    }
  })

  app.use('/api/*', sameOrigin)
  app.use('/api/*', async (c, next) => {
    c.set('now', now())
    await next()
  })

  app.onError((error, c) => {
    console.error('unhandled error', error)
    return apiError(c, 'internal_error')
  })

  app.notFound((c) => apiError(c, 'not_found'))

  app.route('/api/health', health)
  app.route('/api/auth', auth)
  app.route('/api/lender', lender)
  app.route('/api/lenders', lenders)
  app.route('/api/borrowers', borrowers)
  app.route('/api/settings', settings)
  app.route('/api/borrowers', borrowerLoans)
  app.route('/api/loans', loans)
  app.route('/api/my', my)

  return app
}
