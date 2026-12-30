// The admin's lender management: the rules. HTTP is in routes/lenders.ts, SQL in data.ts.
import type {
  CreateLenderRequest,
  CreateLenderResponse,
  LenderListItem,
  LenderResponse,
  LenderStatus,
  LenderTotals,
  ResetLenderPasswordResponse,
  UpdateLenderRequest,
} from '../shared/api'
import { newLenderCode, newPasswordHash, normaliseLogin, throttleKey } from './credentials.mjs'
import {
  findLenderByRequestKey,
  getLender,
  insertLender,
  lenderCodeTaken,
  listLenders,
  readLoanBooks,
  resetLenderPassword,
  setLenderStatus,
  staffEmailTaken,
  updateLender,
  type Ctx,
} from './data'
import { lenderTotals } from './engine/totals'
import { cleanedEmail, cleanedName, done, fail, isRequestKey, temporary, type Result } from './rules'

const CODE_ATTEMPTS = 10

/** Name and email as they will be stored, or why they cannot be. */
function cleaned(input: UpdateLenderRequest): Result<UpdateLenderRequest> {
  const name = cleanedName(input.name)
  if (!name.ok) return name
  const email = cleanedEmail(input.email)
  if (!email.ok) return email
  return done({ name: name.data, email: email.data })
}

/**
 * The list with each lender's totals as of `today`. A lender with a loan that cannot be calculated has
 * `totals: null`; the others, and everything else the admin can do, are not affected.
 */
export async function listLendersWithTotals(db: D1Database, ctx: Ctx, today: string): Promise<LenderListItem[]> {
  const lenders = await listLenders(db, ctx)
  const books = await readLoanBooks(db, ctx)
  return lenders.map((lender) => {
    let totals: LenderTotals | null = null
    try {
      totals = lenderTotals(books.get(lender.id) ?? [], today)
    } catch (error) {
      // The engine's messages are fixed texts: nothing about a borrower or a loan is in them.
      console.error('lender totals unavailable', lender.id, error instanceof Error ? error.message : '')
    }
    return { ...lender, totals }
  })
}

/**
 * A repeated requestKey answers with the lender it made before, without a password; this is looked up
 * before the email, which that lender itself is using.
 */
export async function createLender(
  db: D1Database,
  ctx: Ctx,
  input: CreateLenderRequest & { secret: string; now: number },
): Promise<Result<CreateLenderResponse>> {
  const { requestKey, secret, now } = input
  if (!isRequestKey(requestKey)) return fail('invalid_request')
  const values = cleaned(input)
  if (!values.ok) return values
  const { name, email } = values.data

  const repeat = async () => {
    const lender = await findLenderByRequestKey(db, ctx, requestKey)
    return lender && done<CreateLenderResponse>({ lender, alreadyCreated: true })
  }
  const before = await repeat()
  if (before) return before
  if (await staffEmailTaken(db, ctx, email)) return fail('email_taken')

  const { password, expiresAt } = temporary(now)
  const stored = await newPasswordHash(secret, password)

  for (let attempt = 1; ; attempt++) {
    const code = newLenderCode()
    try {
      await insertLender(db, ctx, { code, name, email, requestKey, password: stored, now, expiresAt })
      break
    } catch (error) {
      // Why it failed is read from the database, not from the error text.
      const raced = await repeat()
      if (raced) return raced
      if (await staffEmailTaken(db, ctx, email)) return fail('email_taken')
      if (attempt >= CODE_ATTEMPTS || !(await lenderCodeTaken(db, ctx, code))) throw error
    }
  }

  const lender = (await findLenderByRequestKey(db, ctx, requestKey))!
  return done({ lender, alreadyCreated: false, temporaryPassword: password, temporaryPasswordExpiresAt: expiresAt })
}

export async function editLender(
  db: D1Database,
  ctx: Ctx,
  lenderId: number,
  input: UpdateLenderRequest & { now: number },
): Promise<Result<LenderResponse>> {
  if (!(await getLender(db, ctx, lenderId))) return fail('not_found')
  const values = cleaned(input)
  if (!values.ok) return values
  const { name, email } = values.data
  if (await staffEmailTaken(db, ctx, email, lenderId)) return fail('email_taken')

  try {
    await updateLender(db, ctx, lenderId, { name, email, now: input.now })
  } catch (error) {
    // Someone else took the email in the meantime; nothing was saved.
    if (await staffEmailTaken(db, ctx, email, lenderId)) return fail('email_taken')
    throw error
  }
  return done({ lender: (await getLender(db, ctx, lenderId))! })
}

export async function changeLenderStatus(
  db: D1Database,
  ctx: Ctx,
  lenderId: number,
  status: LenderStatus,
  now: number,
): Promise<Result<LenderResponse>> {
  await setLenderStatus(db, ctx, lenderId, status, now)
  const lender = await getLender(db, ctx, lenderId)
  return lender ? done({ lender }) : fail('not_found')
}

export async function reissuePassword(
  db: D1Database,
  ctx: Ctx,
  lenderId: number,
  input: { secret: string; now: number },
): Promise<Result<ResetLenderPasswordResponse>> {
  const { secret, now } = input
  const lender = await getLender(db, ctx, lenderId)
  if (!lender) return fail('not_found')

  const { password, expiresAt } = temporary(now)
  const login = normaliseLogin('', lender.email)
  await resetLenderPassword(db, ctx, lenderId, {
    password: await newPasswordHash(secret, password),
    lockoutKey: await throttleKey(secret, 'account', login.code, login.email),
    now,
    expiresAt,
  })
  return done({ lender, temporaryPassword: password, temporaryPasswordExpiresAt: expiresAt })
}
