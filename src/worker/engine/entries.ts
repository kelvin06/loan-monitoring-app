// Whether a new entry may be recorded (T7, T8, U4, U9). The order of the checks is fixed and one code
// is answered (docs/calculation-engine.md). Every function throws InconsistentLoan if the loan as
// stored cannot be calculated.
import { hasVisible } from '../../shared/text'
import { isDate } from './dates'
import { isAmount } from './money'
import { ExcessCash, refuse, type EntryRefusal, type Refused } from './refusal'
import { activeEntries, replayLoan, type LoanEntry, type LoanReplay, type LoanState } from './replay'

type Checked<T> = ({ ok: true } & T) | Refused<EntryRefusal>

const blank = (reason: unknown) => typeof reason !== 'string' || !hasVisible(reason)

/** The loan with one more entry, placed last on its date. */
function withEntry(loan: LoanState, entry: Pick<LoanEntry, 'type' | 'date' | 'cash' | 'discount'>): LoanState {
  const id = loan.entries.reduce((max, other) => Math.max(max, other.id), 0) + 1
  const seq = loan.entries.reduce((max, other) => Math.max(max, other.seq), 0) + 1
  return { ...loan, entries: [...loan.entries, { ...entry, id, seq, targetId: null }] }
}

/** What is owed when an entry dated `date` takes its place: earlier and same-day payments counted. */
function owedOn(loan: LoanState, active: LoanEntry[], date: string): number {
  return replayLoan({ ...loan, entries: active.filter((entry) => entry.date <= date) }, date).totalOwed
}

/** The shared first checks of a payment and a payoff. */
function openForMoney(loan: LoanState, date: string, asOf: string) {
  const current = replayLoan(loan, asOf)
  const { active } = activeEntries(loan, asOf)
  const code: EntryRefusal | null = !isDate(date)
    ? 'invalid_date'
    : current.status === 'cancelled'
      ? 'loan_cancelled'
      : active.some((entry) => entry.type === 'payoff')
        ? 'loan_has_payoff'
        : date > asOf
          ? 'date_in_future'
          : date < loan.releaseDate
            ? 'date_before_release'
            : null
  return { current, active, code }
}

export function checkPayment(
  loan: LoanState,
  payment: { date: string; amount: number },
  asOf: string,
): Checked<{ after: LoanReplay }> {
  const { current, active, code } = openForMoney(loan, payment.date, asOf)
  if (code) return refuse(code)
  if (!isAmount(payment.amount) || payment.amount === 0) return refuse('invalid_amount')
  if (current.totalOwed === 0) return refuse('nothing_owed')
  if (payment.amount > owedOn(loan, active, payment.date)) return refuse('amount_above_owed')

  const entry = { type: 'payment', date: payment.date, cash: payment.amount, discount: 0 } as const
  try {
    return { ok: true, after: replayLoan(withEntry(loan, entry), asOf) }
  } catch (error) {
    // Backdated: a later payment would be left with cash that no instalment needs.
    if (error instanceof ExcessCash) return refuse('would_leave_excess')
    throw error
  }
}

/** The cash of a payoff is what is owed on its date less the discount; the caller does not choose it. */
export function checkPayoff(
  loan: LoanState,
  payoff: { date: string; discount: number; reason?: string | null },
  asOf: string,
): Checked<{ owed: number; cash: number; discount: number; after: LoanReplay }> {
  const { current, active, code } = openForMoney(loan, payoff.date, asOf)
  if (code) return refuse(code)
  if (active.some((entry) => entry.date > payoff.date)) return refuse('payoff_before_payment')
  if (!isAmount(payoff.discount)) return refuse('invalid_amount')
  if (current.totalOwed === 0) return refuse('nothing_owed')
  const owed = owedOn(loan, active, payoff.date)
  const { discount } = payoff
  if (discount > owed) return refuse('discount_above_owed')
  if (discount > 0 && blank(payoff.reason)) return refuse('reason_required')

  const cash = owed - discount
  const after = replayLoan(withEntry(loan, { type: 'payoff', date: payoff.date, cash, discount }), asOf)
  return { ok: true, owed, cash, discount, after }
}

/** The shared last checks of a reversal and a cancellation. */
function dateAndReason(loan: LoanState, date: string, reason: unknown, asOf: string): EntryRefusal | null {
  if (date > asOf) return 'date_in_future'
  if (date < loan.releaseDate) return 'date_before_release'
  return blank(reason) ? 'reason_required' : null
}

export function checkReversal(
  loan: LoanState,
  reversal: { targetId: number; date: string; reason: string },
  asOf: string,
): Checked<object> {
  const current = replayLoan(loan, asOf)
  if (!isDate(reversal.date)) return refuse('invalid_date')
  if (current.status === 'cancelled') return refuse('loan_cancelled')
  const target = loan.entries.find((entry) => entry.id === reversal.targetId)
  if (!target) return refuse('entry_not_found')
  if (target.type !== 'payment' && target.type !== 'payoff') return refuse('entry_not_reversible')
  const { active } = activeEntries(loan, asOf)
  if (!active.includes(target)) return refuse('entry_already_reversed')
  // A payment made before a payoff waits until the payoff is reversed.
  if (target.type === 'payment' && active.some((entry) => entry.type === 'payoff')) return refuse('loan_has_payoff')
  const code = dateAndReason(loan, reversal.date, reversal.reason, asOf)
  return code ? refuse(code) : { ok: true }
}

export function checkCancel(loan: LoanState, cancel: { date: string; reason: string }, asOf: string): Checked<object> {
  const current = replayLoan(loan, asOf)
  if (!isDate(cancel.date)) return refuse('invalid_date')
  if (current.status === 'cancelled') return refuse('loan_cancelled')
  if (activeEntries(loan, asOf).active.length > 0) return refuse('loan_has_payments')
  const code = dateAndReason(loan, cancel.date, cancel.reason, asOf)
  return code ? refuse(code) : { ok: true }
}
