import { Hono } from 'hono'
import { readSettings } from '../data'
import type { AppEnv } from '../env'
import { apiError } from '../errors'
import { answer, jsonObject, limit } from '../http'
import { requireRole, requireSession } from '../middleware'
import { saveSettings } from '../settings'

/** /api/settings: lender only, its own loan defaults. */
export const settings = new Hono<AppEnv>()

const own = [requireSession(), requireRole('lender')] as const

settings.get('/', ...own, async (c) => c.json({ settings: await readSettings(c.env.DB, c.var.ctx) }))

settings.post('/', ...own, limit, async (c) => {
  const body = await jsonObject(c)
  if (!body) return apiError(c, 'invalid_request')
  return answer(c, await saveSettings(c.env.DB, c.var.ctx, body, c.var.now))
})

settings.all('/', (c) => {
  c.header('Allow', 'GET, HEAD, POST')
  return apiError(c, 'method_not_allowed')
})
