// Payments, payoffs and reversals: the rules around the engine's checks. HTTP is in routes/loans.ts,
// SQL in data.ts. A preview and its write are judged by the same function, so they give the same
// refusals and figures. `loanId` must already be known to be the lender's.
import type {
  ApiErrorCode,
  EntryPreviewResponse,
  LoanLedgerResponse,
  LoanStanding,
  PayoffPreviewResponse,
} from '../shared/api'
import { cleanedCancelReason } from '../shared/loans'
import {
  findEventByRequestKey,
  insertEntry,
  ownLenderSuspended,
  readLoan,
  type Ctx,
  type EntryValues,
  type LiveSession,
} from './data'
import { manilaDate } from './engine/dates'
import { checkPayment, checkPayoff, checkReversal } from './engine/entries'
import { InconsistentLoan, type EntryRefusal } from './engine/refusal'
import { replayLoan, type LoanReplay, type LoanState } from './engine/replay'
import { shares, viewLoan } from './loans'
import { done, fail, isRequestKey, type Result } from './rules'

const UNCALCULATED = "This loan's figures cannot be calculated, so nothing can be recorded."

type Typed =
  | { type: 'payment'; date: string; amount: number }
  | { type: 'payoff'; date: string; discount: number; reason: string | null }
  | { type: 'reversal'; targetId: number; reason: string | null }

/** A reason is kept by the rule of a cancel reason; null if it does not meet it. */
const reasonOf = (typed: unknown) => (typeof typed === 'string' ? cleanedCancelReason(typed) : null)

function paymentOf({ date, amountCentavos: amount }: Record<string, unknown>): Typed | null {
  return typeof date === 'string' && typeof amount === 'number' ? { type: 'payment', date, amount } : null
}

/** With no discount there is nothing to give a reason for, and none is kept. */
function payoffOf({ date, discountCentavos: discount, reason }: Record<string, unknown>): Typed | null {
  if (typeof date !== 'string' || typeof discount !== 'number') return null
  if (reason !== undefined && typeof reason !== 'string') return null
  return { type: 'payoff', date, discount, reason: discount > 0 ? reasonOf(reason) : null }
}

function reversalOf(targetId: number, { reason }: Record<string, unknown>): Typed | null {
  return typeof reason === 'string' ? { type: 'reversal', targetId, reason: reasonOf(reason) } : null
}

/** The engine's codes that the API names or words differently. */
function refusal(code: EntryRefusal, typed: Typed): Result<never> {
  if (code === 'entry_not_found') return fail('not_found')
  if (code === 'reason_required') return fail('invalid_reason')
  if (code === 'invalid_amount' && typed.type === 'payoff') {
    return fail(code, 'Enter a discount of 0 or more, with at most two decimals.')
  }
  if (code === 'loan_cancelled') return fail(code, 'This loan is cancelled. Nothing can be recorded on it.')
  if (code === 'loan_has_payoff' && typed.type === 'reversal') {
    return fail(code, 'This payment was made before the payoff. Reverse the payoff first.')
  }
  return fail(code satisfies ApiErrorCode)
}

interface Judged {
  entry: EntryValues & { type: Typed['type'] }
  before: LoanReplay
  after: LoanReplay
  /** Where the new entry goes; for a reversal, where the undone one went. */
  allocation: LoanReplay['allocations'][number]
}

const highest = (state: LoanState, key: 'id' | 'seq') =>
  state.entries.reduce((max, entry) => Math.max(max, entry[key]), 0)

/** May this be recorded today, and what would it do. */
function judge(state: LoanState, typed: Typed, today: string): Result<Judged> {
  try {
    const before = replayLoan(state, today)
    // The number the engine's checks give the new entry too.
    const newId = highest(state, 'id') + 1
    const answer = (entry: Judged['entry'], after: LoanReplay, from = after, allocated = newId) =>
      done({ entry, before, after, allocation: from.allocations.find((a) => a.entryId === allocated)! })

    if (typed.type === 'payment') {
      const { date, amount } = typed
      const result = checkPayment(state, { date, amount }, today)
      if (!result.ok) return refusal(result.code, typed)
      return answer({ type: 'payment', date, cash: amount, discount: 0, reason: null, targetId: null }, result.after)
    }
    if (typed.type === 'payoff') {
      const { date, discount, reason } = typed
      const result = checkPayoff(state, { date, discount, reason }, today)
      if (!result.ok) return refusal(result.code, typed)
      return answer({ type: 'payoff', date, cash: result.cash, discount, reason, targetId: null }, result.after)
    }
    const { targetId, reason } = typed
    const result = checkReversal(state, { targetId, date: today, reason: reason ?? '' }, today)
    if (!result.ok) return refusal(result.code, typed)
    const reversal = { type: 'reversal', date: today, cash: 0, discount: 0, targetId } as const
    const after = replayLoan(
      { ...state, entries: [...state.entries, { ...reversal, id: newId, seq: highest(state, 'seq') + 1 }] },
      today,
    )
    return answer({ ...reversal, reason }, after, before, targetId)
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
  typed: Typed | null,
  today: string,
): Promise<Result<EntryPreviewResponse>> {
  if (!typed) return fail('invalid_request')
  const { state } = (await readLoan(db, ctx, loanId))!
  const judged = judge(state, typed, today)
  if (!judged.ok) return judged
  const { entry, before, after, allocation } = judged.data
  // A reversal shows the money of the entry it undoes.
  const money = entry.targetId === null ? entry : state.entries.find((other) => other.id === entry.targetId)!
  return done({
    asOf: today,
    seq: highest(state, 'seq'),
    date: entry.date,
    cashCentavos: money.cash,
    discountCentavos: money.discount,
    allocation: { cash: shares(allocation.cash), discount: shares(allocation.discount) },
    before: standing(before),
    after: standing(after),
  })
}

export const previewPayment = (db: D1Database, ctx: Ctx, loanId: number, body: Record<string, unknown>, today: string) =>
  preview(db, ctx, loanId, paymentOf(body), today)

export async function previewPayoff(
  db: D1Database,
  ctx: Ctx,
  loanId: number,
  body: Record<string, unknown>,
  today: string,
): Promise<Result<PayoffPreviewResponse>> {
  const result = await preview(db, ctx, loanId, payoffOf(body), today)
  if (!result.ok) return result
  return done({ ...result.data, owedCentavos: result.data.cashCentavos + result.data.discountCentavos })
}

export const previewReversal = (
  db: D1Database,
  ctx: Ctx,
  loanId: number,
  entryId: number,
  body: Record<string, unknown>,
  today: string,
) => preview(db, ctx, loanId, reversalOf(entryId, body), today)

/** Whether what was sent is what that entry was made from. */
function sameEntry(saved: EntryValues, typed: Typed, cash: number | null): boolean {
  if (saved.type !== typed.type) return false
  if (typed.type === 'payment') return saved.date === typed.date && saved.cash === typed.amount
  if (typed.type === 'payoff') {
    return (
      saved.date === typed.date &&
      saved.cash === cash &&
      saved.discount === typed.discount &&
      saved.reason === typed.reason
    )
  }
  return saved.targetId === typed.targetId && saved.reason === typed.reason
}

/**
 * Records one entry. A repeated requestKey with the same loan, type and values answers as the first
 * did; this is looked up first, so that a repeat is not judged again. Otherwise it is written only if
 * the loan is still as the preview saw it: the same highest seq and, for a payoff, the same cash.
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
  // Only a payoff has a figure the server works out and the screen sends back.
  const cash = typed?.type === 'payoff' ? body.cashCentavos : null
  if (
    !typed ||
    typeof seq !== 'number' ||
    !Number.isSafeInteger(seq) ||
    seq < 0 ||
    typeof requestKey !== 'string' ||
    !isRequestKey(requestKey) ||
    (cash !== null && typeof cash !== 'number')
  ) {
    return fail('invalid_request')
  }
  const today = manilaDate(session.now)

  const repeat = async (): Promise<Result<LoanLedgerResponse> | null> => {
    const saved = await findEventByRequestKey(db, ctx, requestKey)
    if (!saved) return null
    if (saved.loanId === loanId && sameEntry(saved, typed, cash)) return viewLoan(db, ctx, loanId, today)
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
  const { entry } = judged.data
  if (cash !== null && entry.cash !== cash) return changed()

  try {
    // seq + 1 is the bound value of the state judged above, never computed by the database.
    if (!(await insertEntry(db, ctx, { ...entry, loanId, seq: seq + 1, requestKey }, session))) {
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

export const recordPayoff = (
  db: D1Database,
  ctx: Ctx,
  loanId: number,
  body: Record<string, unknown>,
  session: LiveSession,
) => record(db, ctx, loanId, payoffOf(body), body, session)

export const reverseEntry = (
  db: D1Database,
  ctx: Ctx,
  loanId: number,
  entryId: number,
  body: Record<string, unknown>,
  session: LiveSession,
) => record(db, ctx, loanId, reversalOf(entryId, body), body, session)
