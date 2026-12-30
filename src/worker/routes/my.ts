import { Hono } from 'hono'
import { manilaDate } from '../engine/dates'
import type { AppEnv } from '../env'
import { apiError } from '../errors'
import { answer, pathId } from '../http'
import { requireRole, requireSession } from '../middleware'
import { listMyLoans, viewMyLoan } from '../myLoans'

/** /api/my: borrower only, their own loans. Nothing here writes. */
export const my = new Hono<AppEnv>()

const own = [requireSession(), requireRole('borrower')] as const

my.get('/loans', ...own, async (c) => c.json(await listMyLoans(c.env.DB, c.var.ctx, manilaDate(c.var.now))))

my.get('/loans/:id', ...own, async (c) => {
  const id = pathId(c)
  if (!id) return apiError(c, 'not_found')
  return answer(c, await viewMyLoan(c.env.DB, c.var.ctx, id, manilaDate(c.var.now)))
})

for (const path of ['/loans', '/loans/:id']) {
  my.all(path, (c) => {
    c.header('Allow', 'GET, HEAD')
    return apiError(c, 'method_not_allowed')
  })
}
