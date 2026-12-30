import { Hono, type Context } from 'hono'
import { createBorrower, editBorrower, listBorrowers, reissueBorrowerPassword, viewBorrower } from '../borrowers'
import { getBorrower } from '../data'
import { manilaDate } from '../engine/dates'
import type { AppEnv } from '../env'
import { apiError } from '../errors'
import { answer, appSecret, fields, jsonObject, limit, pathId } from '../http'
import { requireRole, requireSession } from '../middleware'

/** /api/borrowers: lender only, its own borrowers. */
export const borrowers = new Hono<AppEnv>()

const own = [requireSession(), requireRole('lender')] as const

function methodNotAllowed(path: string, allow: string) {
  borrowers.all(path, (c) => {
    c.header('Allow', allow)
    return apiError(c, 'method_not_allowed')
  })
}

/** The lender's borrower named by the path, or null: not a number, missing and another lender's look alike. */
async function pathBorrower(c: Context<AppEnv>) {
  const id = pathId(c)
  return id ? getBorrower(c.env.DB, c.var.ctx, id) : null
}

borrowers.post('/', ...own, limit, async (c) => {
  const body = await fields(c, ['name', 'email', 'mobile', 'requestKey'], ['address'])
  if (!body) return apiError(c, 'invalid_request')
  const secret = appSecret(c)
  if (!secret) return apiError(c, 'sign_in_unavailable')
  return answer(c, await createBorrower(c.env.DB, c.var.ctx, { ...body, secret, now: c.var.now }))
})
methodNotAllowed('/', 'POST')

borrowers.post('/search', ...own, limit, async (c) => {
  const body = await jsonObject(c)
  const { search = '', page = 1 } = body ?? {}
  if (!body || typeof search !== 'string' || typeof page !== 'number') return apiError(c, 'invalid_request')
  return answer(c, await listBorrowers(c.env.DB, c.var.ctx, { search, page, today: manilaDate(c.var.now) }))
})
// Before the :id routes, which would otherwise take GET /search.
methodNotAllowed('/search', 'POST')

borrowers.get('/:id', ...own, async (c) => {
  const id = pathId(c)
  if (!id) return apiError(c, 'not_found')
  return answer(c, await viewBorrower(c.env.DB, c.var.ctx, id, manilaDate(c.var.now)))
})
methodNotAllowed('/:id', 'GET, HEAD')

// Whose it is comes before the body is read, so another lender's id answers like a missing one.
borrowers.post('/:id/update', ...own, limit, async (c) => {
  const borrower = await pathBorrower(c)
  if (!borrower) return apiError(c, 'not_found')
  const body = await fields(c, ['name', 'email', 'mobile', 'address'])
  if (!body) return apiError(c, 'invalid_request')
  return answer(c, await editBorrower(c.env.DB, c.var.ctx, borrower, { ...body, now: c.var.now }))
})
methodNotAllowed('/:id/update', 'POST')

borrowers.post('/:id/reset-password', ...own, async (c) => {
  const borrower = await pathBorrower(c)
  if (!borrower) return apiError(c, 'not_found')
  const secret = appSecret(c)
  if (!secret) return apiError(c, 'sign_in_unavailable')
  return answer(c, await reissueBorrowerPassword(c.env.DB, c.var.ctx, borrower, { secret, now: c.var.now }))
})
methodNotAllowed('/:id/reset-password', 'POST')
