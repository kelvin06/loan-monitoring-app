import { Hono, type Context } from 'hono'
import type { LenderListResponse, LenderSelfResponse, LenderStatus } from '../../shared/api'
import { ownLender } from '../data'
import { manilaDate } from '../engine/dates'
import type { AppEnv } from '../env'
import { apiError } from '../errors'
import { appSecret, fields, limit } from '../http'
import { changeLenderStatus, createLender, editLender, listLendersWithTotals, reissuePassword, type Result } from '../lenders'
import { requireRole, requireSession } from '../middleware'

/** /api/lenders: admin only. */
export const lenders = new Hono<AppEnv>()

/** /api/lender: the signed-in lender's own record. */
export const lender = new Hono<AppEnv>()

const admin = [requireSession(), requireRole('admin')] as const

function answer<T extends object>(c: Context<AppEnv>, result: Result<T>) {
  return result.ok ? c.json(result.data) : apiError(c, result.code, result.message)
}

/** The :id of the path, or null if it cannot be a lender's. */
function lenderId(c: Context<AppEnv>): number | null {
  const id = c.req.param('id') ?? ''
  return /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)) ? Number(id) : null
}

lenders.get('/', ...admin, async (c) =>
  c.json<LenderListResponse>({
    lenders: await listLendersWithTotals(c.env.DB, c.var.ctx, manilaDate(c.var.now)),
  }),
)

lenders.post('/', ...admin, limit, async (c) => {
  const body = await fields(c, ['name', 'email', 'requestKey'])
  if (!body) return apiError(c, 'invalid_request')
  const secret = appSecret(c)
  if (!secret) return apiError(c, 'sign_in_unavailable')
  return answer(c, await createLender(c.env.DB, c.var.ctx, { ...body, secret, now: c.var.now }))
})

lenders.post('/:id/update', ...admin, limit, async (c) => {
  const id = lenderId(c)
  if (!id) return apiError(c, 'not_found')
  const body = await fields(c, ['name', 'email'])
  if (!body) return apiError(c, 'invalid_request')
  return answer(c, await editLender(c.env.DB, c.var.ctx, id, { ...body, now: c.var.now }))
})

const setStatus = (status: LenderStatus) => async (c: Context<AppEnv>) => {
  const id = lenderId(c)
  if (!id) return apiError(c, 'not_found')
  return answer(c, await changeLenderStatus(c.env.DB, c.var.ctx, id, status, c.var.now))
}

lenders.post('/:id/suspend', ...admin, setStatus('suspended'))
lenders.post('/:id/reactivate', ...admin, setStatus('active'))

lenders.post('/:id/reset-password', ...admin, async (c) => {
  const id = lenderId(c)
  if (!id) return apiError(c, 'not_found')
  const secret = appSecret(c)
  if (!secret) return apiError(c, 'sign_in_unavailable')
  return answer(c, await reissuePassword(c.env.DB, c.var.ctx, id, { secret, now: c.var.now }))
})

lender.get('/self', requireSession(), requireRole('lender'), async (c) =>
  c.json<LenderSelfResponse>({ lender: (await ownLender(c.env.DB, c.var.ctx))! }),
)

for (const [app, path, allow] of [
  [lenders, '/', 'GET, HEAD, POST'],
  [lenders, '/:id/update', 'POST'],
  [lenders, '/:id/suspend', 'POST'],
  [lenders, '/:id/reactivate', 'POST'],
  [lenders, '/:id/reset-password', 'POST'],
  [lender, '/self', 'GET, HEAD'],
] as const) {
  app.all(path, (c) => {
    c.header('Allow', allow)
    return apiError(c, 'method_not_allowed')
  })
}
