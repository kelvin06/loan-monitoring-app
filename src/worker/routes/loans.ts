import { Hono, type Context } from 'hono'
import { getBorrower, ownLoanExists, type LiveSession } from '../data'
import { manilaDate } from '../engine/dates'
import type { AppEnv } from '../env'
import { apiError } from '../errors'
import { answer, fields, jsonObject, limit, pathId } from '../http'
import { cancelLoan, createLoan, listLoans, previewLoan, viewLoan } from '../loans'
import { requireRole, requireSession } from '../middleware'
import {
  previewPayment,
  previewPayoff,
  previewReversal,
  recordPayment,
  recordPayoff,
  reverseEntry,
} from '../entries'

/** /api/borrowers/:id/loans: lender only, a new loan for one of its borrowers. */
export const borrowerLoans = new Hono<AppEnv>()
/** /api/loans: lender only, its own loans. */
export const loans = new Hono<AppEnv>()

const own = [requireSession(), requireRole('lender')] as const

function methodNotAllowed(app: Hono<AppEnv>, path: string, allow: string) {
  app.all(path, (c) => {
    c.header('Allow', allow)
    return apiError(c, 'method_not_allowed')
  })
}

const session = (c: Context<AppEnv>): LiveSession => ({ tokenHash: c.var.tokenHash, now: c.var.now })

/** The lender's borrower named by the path, or null: not a number, missing and another lender's look alike. */
async function pathBorrower(c: Context<AppEnv>) {
  const id = pathId(c)
  return id ? getBorrower(c.env.DB, c.var.ctx, id) : null
}

/** The same for a loan: its id, or null. */
async function pathLoan(c: Context<AppEnv>) {
  const id = pathId(c)
  return id && (await ownLoanExists(c.env.DB, c.var.ctx, id)) ? id : null
}

// Whose it is comes before the body is read, so another lender's id answers like a missing one.
borrowerLoans.post('/:id/loans/preview', ...own, limit, async (c) => {
  const borrower = await pathBorrower(c)
  if (!borrower) return apiError(c, 'not_found')
  const body = await jsonObject(c)
  if (!body) return apiError(c, 'invalid_request')
  return answer(c, previewLoan(borrower, body, manilaDate(c.var.now)))
})
methodNotAllowed(borrowerLoans, '/:id/loans/preview', 'POST')

borrowerLoans.post('/:id/loans', ...own, limit, async (c) => {
  const borrower = await pathBorrower(c)
  if (!borrower) return apiError(c, 'not_found')
  const body = await jsonObject(c)
  if (!body) return apiError(c, 'invalid_request')
  return answer(c, await createLoan(c.env.DB, c.var.ctx, borrower, body, session(c)))
})
methodNotAllowed(borrowerLoans, '/:id/loans', 'POST')

// A POST, so that no name or email is in a URL.
loans.post('/search', ...own, limit, async (c) => {
  const body = await jsonObject(c)
  const { search = '', status = '', page = 1 } = body ?? {}
  if (!body || typeof search !== 'string' || typeof status !== 'string' || typeof page !== 'number') {
    return apiError(c, 'invalid_request')
  }
  return answer(c, await listLoans(c.env.DB, c.var.ctx, { search, status, page, today: manilaDate(c.var.now) }))
})
// Before the :id routes, which would otherwise take GET /search.
methodNotAllowed(loans, '/search', 'POST')

loans.get('/:id', ...own, async (c) => {
  const id = pathId(c)
  if (!id) return apiError(c, 'not_found')
  return answer(c, await viewLoan(c.env.DB, c.var.ctx, id, manilaDate(c.var.now)))
})
methodNotAllowed(loans, '/:id', 'GET, HEAD')

loans.post('/:id/cancel', ...own, limit, async (c) => {
  const id = await pathLoan(c)
  if (!id) return apiError(c, 'not_found')
  const body = await fields(c, ['reason', 'requestKey'])
  if (!body) return apiError(c, 'invalid_request')
  return answer(c, await cancelLoan(c.env.DB, c.var.ctx, id, body, session(c)))
})
methodNotAllowed(loans, '/:id/cancel', 'POST')

/** A lender's loan and a JSON body, in that order: whose it is comes before the body is read. */
async function loanAndBody(c: Context<AppEnv>) {
  const id = await pathLoan(c)
  if (!id) return { refused: apiError(c, 'not_found') }
  const body = await jsonObject(c)
  if (!body) return { refused: apiError(c, 'invalid_request') }
  return { id, body }
}

/** The :entryId of the path, or null if it cannot be a row's. Whether it is this loan's is judged later. */
function pathEntry(c: Context<AppEnv>): number | null {
  const id = c.req.param('entryId') ?? ''
  return /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)) ? Number(id) : null
}

for (const [path, preview, write] of [
  ['/:id/payments', previewPayment, recordPayment],
  ['/:id/payoff', previewPayoff, recordPayoff],
] as const) {
  loans.post(`${path}/preview`, ...own, limit, async (c) => {
    const { refused, id, body } = await loanAndBody(c)
    if (refused) return refused
    return answer(c, await preview(c.env.DB, c.var.ctx, id, body, manilaDate(c.var.now)))
  })
  methodNotAllowed(loans, `${path}/preview`, 'POST')

  loans.post(path, ...own, limit, async (c) => {
    const { refused, id, body } = await loanAndBody(c)
    if (refused) return refused
    return answer(c, await write(c.env.DB, c.var.ctx, id, body, session(c)))
  })
  methodNotAllowed(loans, path, 'POST')
}

const REVERSE = '/:id/entries/:entryId/reverse'

loans.post(`${REVERSE}/preview`, ...own, limit, async (c) => {
  const { refused, id, body } = await loanAndBody(c)
  if (refused) return refused
  const entryId = pathEntry(c)
  if (!entryId) return apiError(c, 'not_found')
  return answer(c, await previewReversal(c.env.DB, c.var.ctx, id, entryId, body, manilaDate(c.var.now)))
})
methodNotAllowed(loans, `${REVERSE}/preview`, 'POST')

loans.post(REVERSE, ...own, limit, async (c) => {
  const { refused, id, body } = await loanAndBody(c)
  if (refused) return refused
  const entryId = pathEntry(c)
  if (!entryId) return apiError(c, 'not_found')
  return answer(c, await reverseEntry(c.env.DB, c.var.ctx, id, entryId, body, session(c)))
})
methodNotAllowed(loans, REVERSE, 'POST')
