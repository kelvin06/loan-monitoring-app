import { Hono } from 'hono'
import type { Env } from './env'
import { apiError } from './errors'
import { health } from './routes/health'

export function createApp() {
  const app = new Hono<{ Bindings: Env }>()

  // Hono's onError only receives Error instances; this also covers anything else thrown.
  app.use('*', async (c, next) => {
    try {
      await next()
    } catch (error) {
      console.error('unhandled error', error)
      c.res = apiError(c, 'internal_error')
    }
  })

  app.onError((error, c) => {
    console.error('unhandled error', error)
    return apiError(c, 'internal_error')
  })

  app.notFound((c) => apiError(c, 'not_found'))

  app.route('/api/health', health)

  return app
}
