// A lender's management of its borrowers: the rules. HTTP is in routes/borrowers.ts, SQL in data.ts.
import type {
  Borrower,
  BorrowerDetailResponse,
  BorrowerListResponse,
  BorrowerLoan,
  BorrowerResponse,
  CreateBorrowerResponse,
  ResetBorrowerPasswordResponse,
  UpdateBorrowerRequest,
} from '../shared/api'
import { hasVisible } from '../shared/text'
import { newPasswordHash, normaliseLogin, passwordLength, throttleKey } from './credentials.mjs'
import {
  borrowerEmailTaken,
  findBorrowerByRequestKey,
  getBorrower,
  insertBorrower,
  ownLender,
  ownLenderSuspended,
  readBorrowerLoans,
  resetBorrowerPassword,
  searchBorrowers,
  updateBorrower,
  type BorrowerLoanState,
  type Ctx,
} from './data'
import { loanFigures, totalOwedOf } from './engine/totals'
import { cleanedEmail, cleanedName, done, EMAIL_MAX, fail, isRequestKey, temporary, type Result } from './rules'

export const PAGE_SIZE = 50
export const ADDRESS_MAX = 200
const SEARCH_MAX = EMAIL_MAX

const EMAIL_TAKEN = 'That email is already used by another of your borrowers.'

interface Cleaned {
  name: string
  email: string
  mobile: string
  address: string | null
}

/** The details as they will be stored, or why they cannot be. */
function cleaned(input: UpdateBorrowerRequest): Result<Cleaned> {
  const name = cleanedName(input.name)
  if (!name.ok) return name
  const email = cleanedEmail(input.email)
  if (!email.ok) return email
  const mobile = input.mobile.trim()
  if (!/^[0-9 +-]{7,20}$/.test(mobile) || mobile.replace(/[^0-9]/g, '').length < 7) return fail('invalid_mobile')
  const address = input.address.trim()
  // One line: control characters and the two Unicode line breaks are refused, as are bidi controls.
  if (passwordLength(address) > ADDRESS_MAX || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(address)) {
    return fail('invalid_address')
  }
  // Nothing to see is no address.
  return done({ name: name.data, email: email.data, mobile, address: hasVisible(address) ? address : null })
}

/** Each loan's figures, or null for one that cannot be calculated; the others are not affected. */
function figuresOf(loan: BorrowerLoanState, today: string): BorrowerLoan['figures'] {
  try {
    return loanFigures(loan.state, today)
  } catch (error) {
    // The engine's messages are fixed texts: nothing about a borrower or a loan is in them.
    console.error('loan figures unavailable', loan.id, error instanceof Error ? error.message : '')
    return null
  }
}

export async function listBorrowers(
  db: D1Database,
  ctx: Ctx,
  input: { search: string; page: number; today: string },
): Promise<Result<BorrowerListResponse>> {
  const search = input.search.trim()
  const { page } = input
  if (passwordLength(search) > SEARCH_MAX || !Number.isSafeInteger(page) || page < 1) return fail('invalid_request')

  const found = await searchBorrowers(db, ctx, {
    search,
    limit: PAGE_SIZE,
    // Far past any real end, and still a whole number the database takes.
    offset: Math.min((page - 1) * PAGE_SIZE, Number.MAX_SAFE_INTEGER),
  })
  const loans = await readBorrowerLoans(db, ctx, found.borrowers.map((borrower) => borrower.id))
  const figures = new Map<number, BorrowerLoan['figures'][]>(found.borrowers.map((borrower) => [borrower.id, []]))
  for (const loan of loans) figures.get(loan.borrowerId)!.push(figuresOf(loan, input.today))

  return done({
    asOf: input.today,
    borrowers: found.borrowers.map(({ id, name, email, mobile }) => ({
      id,
      name,
      email,
      mobile,
      loanCount: figures.get(id)!.length,
      totalOwedCentavos: totalOwedOf(figures.get(id)!),
    })),
    total: found.total,
    page,
    pageSize: PAGE_SIZE,
  })
}

export async function viewBorrower(
  db: D1Database,
  ctx: Ctx,
  borrowerId: number,
  today: string,
): Promise<Result<BorrowerDetailResponse>> {
  const borrower = await getBorrower(db, ctx, borrowerId)
  if (!borrower) return fail('not_found')
  const loans = (await readBorrowerLoans(db, ctx, [borrowerId]))
    .map((loan) => ({
      id: loan.id,
      releaseDate: loan.state.releaseDate,
      principalCentavos: loan.state.principal,
      figures: figuresOf(loan, today),
    }))
    .sort((a, b) => (a.releaseDate < b.releaseDate ? 1 : a.releaseDate > b.releaseDate ? -1 : b.id - a.id))
  return done({ asOf: today, borrower, totalOwedCentavos: totalOwedOf(loans.map((loan) => loan.figures)), loans })
}

/**
 * A write the database refused. If the lender was suspended after the session was checked, the answer is
 * the one its ended session now gets.
 */
async function refusedWrite(db: D1Database, ctx: Ctx, error: unknown): Promise<Result<never>> {
  if (await ownLenderSuspended(db, ctx)) return fail('unauthorized')
  throw error
}

/**
 * A repeated requestKey answers with the borrower it made before, without a password; this is looked up
 * before the email, which that borrower itself is using.
 */
export async function createBorrower(
  db: D1Database,
  ctx: Ctx,
  input: UpdateBorrowerRequest & { requestKey: string; secret: string; now: number },
): Promise<Result<CreateBorrowerResponse>> {
  const { requestKey, secret, now } = input
  if (!isRequestKey(requestKey)) return fail('invalid_request')
  const values = cleaned(input)
  if (!values.ok) return values

  const repeat = async () => {
    const borrower = await findBorrowerByRequestKey(db, ctx, requestKey)
    return borrower && done<CreateBorrowerResponse>({ borrower, alreadyCreated: true })
  }
  const before = await repeat()
  if (before) return before
  if (await borrowerEmailTaken(db, ctx, values.data.email)) return fail('email_taken', EMAIL_TAKEN)

  const { password, expiresAt } = temporary(now)
  const stored = await newPasswordHash(secret, password)
  try {
    await insertBorrower(db, ctx, { ...values.data, requestKey, password: stored, now, expiresAt })
  } catch (error) {
    // Why it failed is read from the database, not from the error text.
    const raced = await repeat()
    if (raced) return raced
    if (await borrowerEmailTaken(db, ctx, values.data.email)) return fail('email_taken', EMAIL_TAKEN)
    return refusedWrite(db, ctx, error)
  }

  const borrower = (await findBorrowerByRequestKey(db, ctx, requestKey))!
  return done({ borrower, alreadyCreated: false, temporaryPassword: password, temporaryPasswordExpiresAt: expiresAt })
}

export async function editBorrower(
  db: D1Database,
  ctx: Ctx,
  borrower: Borrower,
  input: UpdateBorrowerRequest & { now: number },
): Promise<Result<BorrowerResponse>> {
  const values = cleaned(input)
  if (!values.ok) return values
  const { email } = values.data
  if (await borrowerEmailTaken(db, ctx, email, borrower.id)) return fail('email_taken', EMAIL_TAKEN)

  try {
    if (!(await updateBorrower(db, ctx, borrower.id, { ...values.data, now: input.now }))) return fail('unauthorized')
  } catch (error) {
    // Someone else took the email in the meantime; nothing was saved.
    if (await borrowerEmailTaken(db, ctx, email, borrower.id)) return fail('email_taken', EMAIL_TAKEN)
    return refusedWrite(db, ctx, error)
  }
  return done({ borrower: (await getBorrower(db, ctx, borrower.id))! })
}

export async function reissueBorrowerPassword(
  db: D1Database,
  ctx: Ctx,
  borrower: Borrower,
  input: { secret: string; now: number },
): Promise<Result<ResetBorrowerPasswordResponse>> {
  const { secret, now } = input
  const { code } = (await ownLender(db, ctx))!
  const { password, expiresAt } = temporary(now)
  const login = normaliseLogin(code, borrower.email)
  const stored = await newPasswordHash(secret, password)
  const lockoutKey = await throttleKey(secret, 'account', login.code, login.email)
  try {
    await resetBorrowerPassword(db, ctx, borrower.id, { password: stored, lockoutKey, now, expiresAt })
  } catch (error) {
    return refusedWrite(db, ctx, error)
  }
  return done({ borrower, temporaryPassword: password, temporaryPasswordExpiresAt: expiresAt })
}
