import { Hono } from 'hono'
import type { HealthResponse } from '../../shared/api'
import { pingDatabase } from '../data'
import type { Env } from '../env'
import { apiError } from '../errors'

export const health = new Hono<{ Bindings: Env }>()

health.get('/', async (c) => {
  try {
    await pingDatabase(c.env.DB)
  } catch (error) {
    console.error('health: database check failed', error)
    return apiError(c, 'db_unavailable')
  }
  return c.json<HealthResponse>({ ok: true, db: true })
})

health.all('/', (c) => {
  c.header('Allow', 'GET, HEAD')
  return apiError(c, 'method_not_allowed')
})
