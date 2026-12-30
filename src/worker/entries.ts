// Payments and undoing them: the rules around the engine's checks. HTTP is in routes/loans.ts, SQL in
// data.ts. A preview and its write are judged by the same function, so they give the same refusals and
// figures. `loanId` must already be known to be the lender's.
//
// Two rules are the app's own, on top of the engine's: a payment is not dated before the latest active
// payment, and only that latest payment can be undone (docs/loan-rules.md).
import type {
  EntryPreviewResponse,
  LoanLedgerResponse,
  LoanStanding,
  PaymentPreviewResponse,
} from '../shared/api'
import {
  findEventByRequestKey,
  insertEntry,
  ownLenderSuspended,
  readLoan,
  type Ctx,
  type EntryValues,
  type LiveSession,
} from './data'
import { isDate, manilaDate } from './engine/dates'
import { checkPayment, checkReversal } from './engine/entries'
import { InconsistentLoan, type EntryRefusal } from './engine/refusal'
import { activeEntries, replayLoan, type LoanReplay, type LoanState } from './engine/replay'
import { shares, viewLoan } from './loans'
import { done, fail, isRequestKey, type Result } from './rules'

const UNCALCULATED = "This loan's figures cannot be calculated, so nothing can be recorded."
/** The database asks every reversal for a reason, and the lender types none. */
export const UNDO_REASON = 'Undone by the lender.'

/** `amount` null is "Mark as paid": what the oldest unpaid instalment owes on the date. */
type Typed = { type: 'payment'; date: string; amount: number | null } | { type: 'reversal'; targetId: number }

function paymentOf({ date, amountCentavos: amount }: Record<string, unknown>): Typed | null {
  if (typeof date !== 'string' || (amount !== undefined && typeof amount !== 'number')) return null
  return { type: 'payment', date, amount: amount ?? null }
}

/** The engine's codes that the API names or words differently. */
function refusal(code: EntryRefusal, typed: Typed): Result<never> {
  switch (code) {
    case 'entry_not_found':
      return fail('not_found')
    case 'loan_cancelled':
      return fail(code, 'This loan is cancelled. Nothing can be recorded on it.')
    // Only data from before payoffs were removed has one. It closed the loan, after every payment.
    case 'loan_has_payoff':
      return fail(typed.type === 'payment' ? 'nothing_owed' : 'not_latest_payment')
    // Payoffs, typed reasons and backdating are not offered, so these cannot be the caller's doing.
    case 'reason_required':
    case 'payoff_before_payment':
    case 'discount_above_owed':
    case 'would_leave_excess':
    case 'loan_has_payments':
      throw new Error(`unexpected refusal: ${code}`)
    default:
      return fail(code)
  }
}

type Row = PaymentPreviewResponse['row']

/** The oldest unpaid instalment on `date`, with every active payment dated up to then. */
function oldestUnpaid(state: LoanState, date: string, today: string): Row | null {
  if (!isDate(date) || date < state.releaseDate || date > today) return null
  const entries = activeEntries(state, today).active.filter((entry) => entry.date <= date)
  const row = replayLoan({ ...state, entries }, date).instalments.find((instalment) => instalment.unpaid > 0)
  return row
    ? { number: row.number, dueDate: row.dueDate, unpaidCentavos: row.unpaid, unpaidPenaltyCentavos: row.unpaidPenalty }
    : null
}

interface Judged {
  entry: EntryValues & { type: Typed['type'] }
  /** The money shown: the new payment's, or that of the one being undone. */
  cash: number
  before: LoanReplay
  after: LoanReplay
  allocation: LoanReplay['allocations'][number]['cash']
  row: Row | null
}

const highest = (state: LoanState, key: 'id' | 'seq') =>
  state.entries.reduce((max, entry) => Math.max(max, entry[key]), 0)

/** May this be recorded today, and what would it do. */
function judge(state: LoanState, typed: Typed, today: string): Result<Judged> {
  try {
    const before = replayLoan(state, today)
    const latest = activeEntries(state, today).active.at(-1)
    // The number the engine's checks give the new entry too.
    const newId = highest(state, 'id') + 1
    const goesTo = (replay: LoanReplay, entryId: number) =>
      replay.allocations.find((allocation) => allocation.entryId === entryId)!.cash

    if (typed.type === 'payment') {
      const { date } = typed
      const row = oldestUnpaid(state, date, today)
      // With no unpaid row the engine says why before it looks at the amount.
      const amount = typed.amount ?? row?.unpaidCentavos ?? 1
      const result = checkPayment(state, { date, amount }, today)
      const backdated = !!latest && isDate(date) && date >= state.releaseDate && date < latest.date
      // A backdated date is the thing to put right before anything about the amount.
      const aboutAmount = ['invalid_amount', 'amount_above_owed', 'would_leave_excess']
      if (backdated && (result.ok || aboutAmount.includes(result.code))) return fail('date_before_latest_payment')
      if (!result.ok) return refusal(result.code, typed)
      return done({
        entry: { type: 'payment', date, cash: amount, reason: null, targetId: null },
        cash: amount,
        before,
        after: result.after,
        allocation: goesTo(result.after, newId),
        row,
      })
    }

    const { targetId } = typed
    const result = checkReversal(state, { targetId, date: today, reason: UNDO_REASON }, today)
    if (!result.ok) return refusal(result.code, typed)
    const target = state.entries.find((entry) => entry.id === targetId)!
    if (target.type !== 'payment') return fail('entry_not_reversible')
    if (latest!.id !== targetId) return fail('not_latest_payment')
    const reversal = { type: 'reversal', date: today, cash: 0, targetId } as const
    const after = replayLoan(
      { ...state, entries: [...state.entries, { ...reversal, discount: 0, id: newId, seq: highest(state, 'seq') + 1 }] },
      today,
    )
    return done({
      entry: { ...reversal, reason: UNDO_REASON },
      cash: target.cash,
      before,
      after,
      allocation: goesTo(before, targetId),
      row: null,
    })
  } catch (error) {
    if (!(error instanceof InconsistentLoan)) throw error
    // The engine's messages are fixed texts: nothing about a borrower or a loan is in them.
    console.error('loan figures unavailable', error.message)
    return fail('internal_error', UNCALCULATED)
  }
}

const standing = ({ status, totalOwed }: LoanReplay): LoanStanding => ({ status, totalOwedCentavos: totalOwed })

async function preview(
  db: D1Database,
  ctx: Ctx,
  loanId: number,
  typed: Typed,
  today: string,
): Promise<Result<EntryPreviewResponse & { row?: Row }>> {
  const { state } = (await readLoan(db, ctx, loanId))!
  const judged = judge(state, typed, today)
  if (!judged.ok) return judged
  const { entry, cash, before, after, allocation, row } = judged.data
  return done({
    asOf: today,
    seq: highest(state, 'seq'),
    date: entry.date,
    cashCentavos: cash,
    allocation: shares(allocation),
    before: standing(before),
    after: standing(after),
    ...(row && { row }),
  })
}

export async function previewPayment(
  db: D1Database,
  ctx: Ctx,
  loanId: number,
  body: Record<string, unknown>,
  today: string,
): Promise<Result<EntryPreviewResponse & { row?: Row }>> {
  const typed = paymentOf(body)
  return typed ? preview(db, ctx, loanId, typed, today) : fail('invalid_request')
}

export const previewUndo = (db: D1Database, ctx: Ctx, loanId: number, entryId: number, today: string) =>
  preview(db, ctx, loanId, { type: 'reversal', targetId: entryId }, today)

/** Whether what was sent is what that entry was made from. */
function sameEntry(saved: EntryValues, typed: Typed): boolean {
  if (saved.type !== typed.type) return false
  return typed.type === 'payment'
    ? saved.date === typed.date && saved.cash === typed.amount
    : saved.targetId === typed.targetId
}

/**
 * Records one entry. A repeated requestKey with the same loan, type and values answers as the first
 * did; this is looked up first, so that a repeat is not judged again. Otherwise it is written only if
 * the loan is still as the preview saw it: the same highest seq.
 */
async function record(
  db: D1Database,
  ctx: Ctx,
  loanId: number,
  typed: Typed | null,
  body: Record<string, unknown>,
  session: LiveSession,
): Promise<Result<LoanLedgerResponse>> {
  const { seq, requestKey } = body
  if (
    !typed ||
    (typed.type === 'payment' && typed.amount === null) ||
    typeof seq !== 'number' ||
    !Number.isSafeInteger(seq) ||
    seq < 0 ||
    typeof requestKey !== 'string' ||
    !isRequestKey(requestKey)
  ) {
    return fail('invalid_request')
  }
  const today = manilaDate(session.now)

  const repeat = async (): Promise<Result<LoanLedgerResponse> | null> => {
    const saved = await findEventByRequestKey(db, ctx, requestKey)
    if (!saved) return null
    if (saved.loanId === loanId && sameEntry(saved, typed)) return viewLoan(db, ctx, loanId, today)
    return fail(
      'request_key_conflict',
      `This form was already used for loan #${saved.loanId} with other details. Nothing new was recorded. Check that loan first.`,
      saved.loanId,
    )
  }
  // The same confirmation may have landed since it was looked up.
  const changed = async () => (await repeat()) ?? fail('loan_changed')

  const before = await repeat()
  if (before) return before
  const { state } = (await readLoan(db, ctx, loanId))!
  if (highest(state, 'seq') !== seq) return changed()
  const judged = judge(state, typed, today)
  if (!judged.ok) return judged

  try {
    // seq + 1 is the bound value of the state judged above, never computed by the database.
    if (!(await insertEntry(db, ctx, { ...judged.data.entry, loanId, seq: seq + 1, requestKey }, session))) {
      return fail('unauthorized')
    }
  } catch (error) {
    // Why it failed is read from the database, not from the error text.
    const raced = await repeat()
    if (raced) return raced
    if (await ownLenderSuspended(db, ctx)) return fail('unauthorized')
    if (highest((await readLoan(db, ctx, loanId))!.state, 'seq') !== seq) return changed()
    throw error
  }
  return viewLoan(db, ctx, loanId, today)
}

export const recordPayment = (
  db: D1Database,
  ctx: Ctx,
  loanId: number,
  body: Record<string, unknown>,
  session: LiveSession,
) => record(db, ctx, loanId, paymentOf(body), body, session)

export const undoPayment = (
  db: D1Database,
  ctx: Ctx,
  loanId: number,
  entryId: number,
  body: Record<string, unknown>,
  session: LiveSession,
) => record(db, ctx, loanId, { type: 'reversal', targetId: entryId }, body, session)
