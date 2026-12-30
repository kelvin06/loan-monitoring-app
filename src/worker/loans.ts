// A lender's loans: the rules. HTTP is in routes/loans.ts, SQL in data.ts, money in engine/.
import type {
  ApiErrorCode,
  Borrower,
  CreateLoanResponse,
  DueInstalment,
  DueListResponse,
  LedgerEntry,
  LedgerShare,
  LoanFee,
  LoanLedgerResponse,
  LoanListItem,
  LoanListResponse,
  LoanPreviewResponse,
  LoanStatus,
  NextDue,
  SettingFee,
} from '../shared/api'
import { cleanedCancelReason } from '../shared/loans'
import { passwordLength } from './credentials.mjs'
import {
  findEventByRequestKey,
  findLoanByRequestKey,
  insertCancel,
  insertLoan,
  listLoanHeads,
  ownLenderSuspended,
  readLoan,
  readLoanStates,
  type Ctx,
  type LiveSession,
  type LoanRecord,
} from './data'
import { checkCancel } from './engine/entries'
import { manilaDate } from './engine/dates'
import { InconsistentLoan, type EntryRefusal, type ScheduleRefusal } from './engine/refusal'
import { activeEntries, replayLoan, type LoanReplay, type LoanState } from './engine/replay'
import { planLoan, type LoanPlan, type LoanTerms } from './engine/schedule'
import { done, EMAIL_MAX, fail, isRequestKey, type Result } from './rules'
import { cleanedFees } from './settings'

export const PAGE_SIZE = 50
/** As many tries as entries could keep landing between the read and the write. */
const CANCEL_ATTEMPTS = 3

/** The engine's codes that the API names differently. */
const planCode = (code: ScheduleRefusal): ApiErrorCode => (code === 'invalid_grace' ? 'invalid_grace_days' : code)

const NUMBERS = [
  'loanAmountCentavos',
  'downPaymentCentavos',
  'rateBp',
  'termMonths',
  'penaltyBp',
  'graceDays',
] as const
const STRINGS = ['method', 'scheduleType', 'releaseDate', 'firstDueDate'] as const

interface Terms {
  terms: LoanTerms
  /** The fees as cleaned, for comparing with a saved loan. */
  fees: SettingFee[]
}

/**
 * The request body as the engine takes it, or why it cannot be. Only the fields named here are read, so
 * nothing computed can be sent. The fee names and values follow the rule of the settings. The limits of
 * everything else are the engine's.
 */
function readTerms(body: Record<string, unknown>): Result<Terms> {
  if (
    NUMBERS.some((name) => typeof body[name] !== 'number') ||
    STRINGS.some((name) => typeof body[name] !== 'string') ||
    !Array.isArray(body.fees)
  ) {
    return fail('invalid_request')
  }
  const dueDays = body.dueDays ?? null
  if (dueDays !== null && (!Array.isArray(dueDays) || dueDays.some((day) => typeof day !== 'number'))) {
    return fail('invalid_request')
  }
  const fees = cleanedFees(body.fees)
  if (!fees.ok) return fees

  const n = body as Record<(typeof NUMBERS)[number], number>
  const s = body as Record<(typeof STRINGS)[number], string>
  return done({
    fees: fees.data,
    terms: {
      loanAmount: n.loanAmountCentavos,
      downPayment: n.downPaymentCentavos,
      rateBp: n.rateBp,
      termMonths: n.termMonths,
      method: s.method as LoanTerms['method'],
      scheduleType: s.scheduleType as LoanTerms['scheduleType'],
      dueDays: dueDays as [number, number] | null,
      releaseDate: s.releaseDate,
      firstDueDate: s.firstDueDate,
      penaltyBp: n.penaltyBp,
      graceDays: n.graceDays,
      fees: fees.data.map((fee) =>
        fee.kind === 'fixed'
          ? { name: fee.name, kind: fee.kind, amount: fee.amountCentavos }
          : { name: fee.name, kind: fee.kind, percentBp: fee.percentBp },
      ),
    },
  })
}

function planned({ terms }: Terms, today: string): Result<LoanPlan> {
  const result = planLoan(terms, today)
  return result.ok ? done(result.plan) : fail(planCode(result.code))
}

const planFees = (plan: LoanPlan): LoanFee[] =>
  plan.fees.map(({ name, kind, percentBp, amount }) => ({ name, kind, percentBp, amountCentavos: amount }))

export function previewLoan(
  borrower: Borrower,
  body: Record<string, unknown>,
  today: string,
): Result<LoanPreviewResponse> {
  const read = readTerms(body)
  if (!read.ok) return read
  const result = planned(read.data, today)
  if (!result.ok) return result
  const plan = result.data
  return done({
    asOf: today,
    borrower: { id: borrower.id, name: borrower.name },
    preview: {
      principalCentavos: plan.principal,
      fees: planFees(plan),
      feeTotalCentavos: plan.feeTotal,
      moneyReleasedCentavos: plan.moneyReleased,
      instalmentCount: plan.instalmentCount,
      totalInterestCentavos: plan.totalInterest,
      totalToPayCentavos: plan.principal + plan.totalInterest,
      dueDays: plan.dueDays,
      releaseIsPast: plan.releaseIsPast,
      instalments: plan.instalments.map((row) => ({
        number: row.number,
        dueDate: row.dueDate,
        principalCentavos: row.principal,
        interestCentavos: row.interest,
        totalCentavos: row.total,
        balanceCentavos: row.balance,
      })),
    },
  })
}

type Saved = NonNullable<Awaited<ReturnType<typeof findLoanByRequestKey>>>

/** Whether what was sent is what that loan was made from. */
function sameLoan({ loan, fees }: Saved, borrowerId: number, { terms, fees: sent }: Terms): boolean {
  const days = terms.dueDays ? [...terms.dueDays].sort((a, b) => a - b) : null
  const stored = loan.dueDay1 === null ? null : [loan.dueDay1, loan.dueDay2]
  const feeValue = (fee: SettingFee | LoanFee) => [
    fee.name,
    fee.kind,
    fee.kind === 'fixed' ? fee.amountCentavos : fee.percentBp,
  ]
  return (
    JSON.stringify([
      loan.borrowerId,
      loan.loanAmountCentavos,
      loan.downPaymentCentavos,
      loan.rateBp,
      loan.termMonths,
      loan.method,
      loan.scheduleType,
      stored,
      loan.releaseDate,
      loan.firstDueDate,
      loan.penaltyBp,
      loan.graceDays,
      fees.map(feeValue),
    ]) ===
    JSON.stringify([
      borrowerId,
      terms.loanAmount,
      terms.downPayment,
      terms.rateBp,
      terms.termMonths,
      terms.method,
      terms.scheduleType,
      days,
      terms.releaseDate,
      terms.firstDueDate,
      terms.penaltyBp,
      terms.graceDays,
      sent.map(feeValue),
    ])
  )
}

const keyUsed = (loanId: number) =>
  fail(
    'request_key_conflict',
    `This form already saved loan #${loanId} with other details. Nothing new was saved. Check that loan first.`,
    loanId,
  )

/**
 * Saves the loan the engine plans from the sent terms. A repeated requestKey with the same borrower and
 * terms answers with the loan it made before; this is looked up first, so that a repeat is not judged
 * again on a later day.
 */
export async function createLoan(
  db: D1Database,
  ctx: Ctx,
  borrower: Borrower,
  body: Record<string, unknown>,
  session: LiveSession,
): Promise<Result<CreateLoanResponse>> {
  const { requestKey } = body
  if (typeof requestKey !== 'string' || !isRequestKey(requestKey)) return fail('invalid_request')
  const read = readTerms(body)
  if (!read.ok) return read

  const repeat = async (): Promise<Result<CreateLoanResponse> | null> => {
    const saved = await findLoanByRequestKey(db, ctx, requestKey)
    if (!saved) return null
    return sameLoan(saved, borrower.id, read.data)
      ? done({ loanId: saved.loan.id, alreadyCreated: true })
      : keyUsed(saved.loan.id)
  }
  const before = await repeat()
  if (before) return before

  const today = manilaDate(session.now)
  const result = planned(read.data, today)
  if (!result.ok) return result
  const plan = result.data
  const { terms } = read.data

  let written: boolean
  try {
    written = await insertLoan(
      db,
      ctx,
      {
        borrowerId: borrower.id,
        requestKey,
        terms: {
          loanAmountCentavos: terms.loanAmount,
          downPaymentCentavos: terms.downPayment,
          principalCentavos: plan.principal,
          feeTotalCentavos: plan.feeTotal,
          moneyReleasedCentavos: plan.moneyReleased,
          rateBp: terms.rateBp,
          termMonths: terms.termMonths,
          method: terms.method,
          scheduleType: terms.scheduleType,
          releaseDate: terms.releaseDate,
          firstDueDate: terms.firstDueDate,
          penaltyBp: terms.penaltyBp,
          graceDays: terms.graceDays,
        },
        dueDays: plan.dueDays,
        fees: planFees(plan),
        instalments: plan.instalments.map(({ number, dueDate, principal, interest }) => ({
          number,
          dueDate,
          principal,
          interest,
        })),
      },
      session,
    )
  } catch (error) {
    // Why it failed is read from the database, not from the error text.
    const raced = await repeat()
    if (raced) return raced
    if (await ownLenderSuspended(db, ctx)) return fail('unauthorized')
    throw error
  }
  // The session ended after it was checked: the answer it now gets.
  if (!written) return fail('unauthorized')
  const saved = (await findLoanByRequestKey(db, ctx, requestKey))!
  return done({ loanId: saved.loan.id, alreadyCreated: false })
}

/** The loan replayed, or null for one that cannot be calculated: there are no partial figures. */
export function replayed(loanId: number, state: LoanState, today: string): LoanReplay | null {
  try {
    return replayLoan(state, today)
  } catch (error) {
    // The engine's messages are fixed texts: nothing about a borrower or a loan is in them.
    console.error('loan figures unavailable', loanId, error instanceof Error ? error.message : '')
    return null
  }
}

function nextDue(replay: LoanReplay): NextDue | null {
  const row = replay.instalments.find((instalment) => instalment.unpaid > 0)
  return row ? { number: row.number, dueDate: row.dueDate, amountCentavos: row.unpaid } : null
}

/** The figures of a loan in a list, the same for the lender's and the borrower's. */
export const listFigures = (replay: LoanReplay | null): LoanListItem['figures'] =>
  replay && {
    status: replay.status,
    totalOwedCentavos: replay.totalOwed,
    overdueCentavos: replay.overdue,
    nextDue: nextDue(replay),
  }

export async function listLoans(
  db: D1Database,
  ctx: Ctx,
  input: { search: string; status: string; page: number; today: string },
): Promise<Result<LoanListResponse>> {
  const search = input.search.trim()
  const { status, page, today } = input
  const statuses: (LoanStatus | '')[] = ['', 'active', 'fully_paid', 'cancelled']
  if (
    passwordLength(search) > EMAIL_MAX ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !(statuses as string[]).includes(status)
  ) {
    return fail('invalid_request')
  }

  const heads = await listLoanHeads(db, ctx, search)
  const start = (page - 1) * PAGE_SIZE
  // Without a filter only the page is calculated; with one, every match has to be.
  const wanted = status ? heads : heads.slice(start, start + PAGE_SIZE)
  const states = await readLoanStates(db, ctx, wanted.map((head) => head.id))
  const items = wanted.map(
    (head): LoanListItem => ({ ...head, figures: listFigures(replayed(head.id, states.get(head.id)!, today)) }),
  )
  const matching = status ? items.filter((item) => item.figures?.status === status) : items
  return done({
    asOf: today,
    loans: status ? matching.slice(start, start + PAGE_SIZE) : matching,
    total: status ? matching.length : heads.length,
    page,
    pageSize: PAGE_SIZE,
  })
}

export const shares = (rows: LoanReplay['allocations'][number]['cash']): LedgerShare[] =>
  rows.map((row) => ({
    number: row.number,
    penaltyCentavos: row.penalty,
    interestCentavos: row.interest,
    principalCentavos: row.principal,
  }))

function ledgerEntries({ state, reasons }: LoanRecord, replay: LoanReplay | null): LedgerEntry[] {
  const reversed = new Set(state.entries.filter((e) => e.type === 'reversal').map((e) => e.targetId))
  return state.entries.map((entry) => {
    const allocation = replay?.allocations.find((a) => a.entryId === entry.id)
    return {
      id: entry.id,
      type: entry.type,
      date: entry.date,
      cashCentavos: entry.cash,
      discountCentavos: entry.discount,
      reason: reasons.get(entry.id) ?? null,
      reversesEntryId: entry.targetId,
      reversed: reversed.has(entry.id),
      allocation: allocation ? { cash: shares(allocation.cash), discount: shares(allocation.discount) } : null,
    }
  })
}

/** The lender's ledger. The borrower's takes what it may show from this, so their figures cannot differ. */
export function ledger(record: LoanRecord, today: string): LoanLedgerResponse {
  const { loan, fees, state } = record
  const { id, borrowerId, borrowerName, dueDay1, dueDay2, ...terms } = loan
  const replay = replayed(id, state, today)
  const rows = replay?.instalments
  const total = (part: 'unpaidInterest' | 'unpaidPenalty') => rows!.reduce((sum, row) => sum + row[part], 0)
  const cancel = state.entries.find((entry) => entry.type === 'cancel')

  let balance = terms.principalCentavos
  const instalments = state.instalments.map((row) => {
    balance -= row.principal
    const now = rows?.find((other) => other.number === row.number)
    return {
      number: row.number,
      dueDate: row.dueDate,
      principalCentavos: row.principal,
      interestCentavos: row.interest,
      totalCentavos: row.principal + row.interest,
      balanceCentavos: balance,
      state: now
        ? {
            penaltyCentavos: now.penalty,
            unpaidPenaltyCentavos: now.unpaidPenalty,
            unpaidInterestCentavos: now.unpaidInterest,
            unpaidPrincipalCentavos: now.unpaidPrincipal,
            unpaidCentavos: now.unpaid,
            status: now.status,
          }
        : null,
    }
  })

  return {
    asOf: today,
    loan: {
      ...terms,
      id,
      borrower: { id: borrowerId, name: borrowerName },
      totalInterestCentavos: state.instalments.reduce((sum, row) => sum + row.interest, 0),
      dueDays: dueDay1 === null ? null : [dueDay1, dueDay2!],
      fees,
    },
    figures: replay && {
      status: replay.status,
      totalOwedCentavos: replay.totalOwed,
      overdueCentavos: replay.overdue,
      unpaidPrincipalCentavos: replay.unpaidPrincipal,
      unpaidInterestCentavos: total('unpaidInterest'),
      unpaidPenaltyCentavos: total('unpaidPenalty'),
      nextDue: nextDue(replay),
    },
    instalments,
    entries: ledgerEntries(record, replay),
    cancellation: cancel ? { date: cancel.date, reason: record.reasons.get(cancel.id) ?? '' } : null,
    canCancel: !!replay && replay.status !== 'cancelled' && activeEntries(state, today).active.length === 0,
  }
}

/** What is due today or overdue across the lender's loans, oldest due first. */
export async function listDue(db: D1Database, ctx: Ctx, today: string): Promise<DueListResponse> {
  const heads = await listLoanHeads(db, ctx, '')
  const states = await readLoanStates(db, ctx, heads.map((head) => head.id))
  const instalments: DueInstalment[] = []
  const uncalculated: DueListResponse['uncalculated'] = []
  for (const { id: loanId, borrowerId, borrowerName, releaseDate, principalCentavos } of heads) {
    const state = states.get(loanId)!
    const replay = replayed(loanId, state, today)
    if (!replay) {
      uncalculated.push({ loanId, borrowerId, borrowerName })
      continue
    }
    // A cancelled loan's instalments have no status, and a paid one is 'paid'.
    for (const row of replay.instalments) {
      if (row.status !== 'overdue' && row.status !== 'due_today') continue
      instalments.push({
        loanId,
        borrowerId,
        borrowerName,
        releaseDate,
        principalCentavos,
        number: row.number,
        instalmentCount: state.instalmentCount,
        dueDate: row.dueDate,
        status: row.status,
        unpaidCentavos: row.unpaid,
        unpaidPenaltyCentavos: row.unpaidPenalty,
      })
    }
  }
  instalments.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.loanId - b.loanId || a.number - b.number)
  const total = (status: DueInstalment['status']) =>
    instalments.reduce((sum, row) => (row.status === status ? sum + row.unpaidCentavos : sum), 0)
  return {
    asOf: today,
    instalments,
    dueTodayCentavos: total('due_today'),
    overdueCentavos: total('overdue'),
    uncalculated,
  }
}

export async function viewLoan(
  db: D1Database,
  ctx: Ctx,
  loanId: number,
  today: string,
): Promise<Result<LoanLedgerResponse>> {
  const record = await readLoan(db, ctx, loanId)
  return record ? done(ledger(record, today)) : fail('not_found')
}

const UNCALCULATED = "This loan's figures cannot be calculated, so it cannot be cancelled."

/** The engine's answer to "may this loan be cancelled today". Throws InconsistentLoan. */
function cancelRefusal(state: LoanState, reason: string, today: string): EntryRefusal | null {
  const result = checkCancel(state, { date: today, reason }, today)
  return result.ok ? null : result.code
}

/**
 * Cancels a loan of the lender's, dated today in Manila. A repeat with the same requestKey on the same
 * loan succeeds and writes nothing. `loanId` must already be known to be the lender's.
 */
export async function cancelLoan(
  db: D1Database,
  ctx: Ctx,
  loanId: number,
  input: { reason: string; requestKey: string },
  session: LiveSession,
): Promise<Result<LoanLedgerResponse>> {
  const { requestKey } = input
  if (!isRequestKey(requestKey)) return fail('invalid_request')
  const reason = cleanedCancelReason(input.reason)
  if (reason === null) return fail('invalid_reason')
  const today = manilaDate(session.now)

  const repeat = async () => {
    const entry = await findEventByRequestKey(db, ctx, requestKey)
    if (!entry) return null
    if (entry.loanId === loanId && entry.type === 'cancel') return viewLoan(db, ctx, loanId, today)
    return keyUsed(entry.loanId)
  }

  for (let attempt = 1; ; attempt++) {
    const before = await repeat()
    if (before) return before
    const { state } = (await readLoan(db, ctx, loanId))!
    let refused: EntryRefusal | null
    try {
      refused = cancelRefusal(state, reason, today)
    } catch (error) {
      if (!(error instanceof InconsistentLoan)) throw error
      console.error('loan figures unavailable', loanId, error.message)
      return fail('internal_error', UNCALCULATED)
    }
    if (refused === 'loan_cancelled' || refused === 'loan_has_payments') return fail(refused)
    // The date is today and the reason is checked, so nothing else can be the caller's doing.
    if (refused) throw new Error(`cancel refused: ${refused}`)

    const seq = state.entries.reduce((max, entry) => Math.max(max, entry.seq), 0) + 1
    try {
      if (!(await insertCancel(db, ctx, { loanId, seq, date: today, reason, requestKey }, session))) {
        return fail('unauthorized')
      }
    } catch (error) {
      if (await ownLenderSuspended(db, ctx)) return fail('unauthorized')
      // Another entry may have landed first: read again.
      if (attempt >= CANCEL_ATTEMPTS) throw error
      continue
    }
    return viewLoan(db, ctx, loanId, today)
  }
}
