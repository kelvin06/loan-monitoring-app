// Recording a payment and undoing one, without the screen: what is typed, what is sent, when an action
// is offered and the words around it. The Worker judges every entry and works out every figure.
import type {
  ApiErrorCode,
  EntryPreviewResponse,
  LedgerEntry,
  LoanLedgerResponse,
  LoanStatus,
  PaymentPreviewRequest,
  PaymentPreviewResponse,
} from '../shared/api'
import type { ApiFailure } from './api'
import { calendarDate, pesos } from './format'
import { readHundredths } from './settingsForm'

export type EntryKind = 'payment' | 'undo'
export type EntryField = 'amount' | 'date'
export type EntryErrors = Partial<Record<EntryField, string>>

const MONEY = 'Use digits with at most two decimals, such as 1,500.00.'

/** Whole centavos from the digits, or null if this is not a peso amount. */
function centavos(text: string): number | null {
  const value = readHundredths(text, true)
  return value !== null && Number.isSafeInteger(value) ? value : null
}

/** What is wrong with a typed amount, if anything. */
export function amountError(typed: string): string | undefined {
  if (!typed.trim()) return 'Enter the amount received.'
  const value = centavos(typed)
  if (value === null) return MONEY
  if (value === 0) return 'Enter an amount above 0.00.'
}

/**
 * What to ask the Worker about, or every problem at once. `amount` null is "Mark as paid": no amount
 * is sent, and the Worker answers with what the row owes on the date.
 */
export function checkEntry(
  date: string,
  amount: string | null,
): { errors: EntryErrors; request: PaymentPreviewRequest | null } {
  const errors: EntryErrors = {}
  const wrong = amount === null ? undefined : amountError(amount)
  if (wrong) errors.amount = wrong
  if (!date) errors.date = 'Enter the date the money was paid.'
  if (Object.keys(errors).length) return { errors, request: null }
  return { errors, request: { date, ...(amount !== null && { amountCentavos: centavos(amount)! }) } }
}

/** After these there is nothing left to try in this dialog: the loan or the payment has moved on. */
const CLOSED_OFF: ApiErrorCode[] = [
  'loan_cancelled',
  'nothing_owed',
  'not_latest_payment',
  'entry_already_reversed',
  'entry_not_reversible',
  'not_found',
  'request_key_conflict',
]

/**
 * A refused preview or write: the field it is about, or the message to show above the form. `typed`
 * is whether there is an amount field: with "Mark as paid" there is none.
 */
export function entryFailure(
  { code, message }: ApiFailure,
  typed: boolean,
): { field?: EntryField; message: string; closedOff: boolean } {
  const fields: Partial<Record<ApiErrorCode, EntryField>> = {
    invalid_date: 'date',
    date_in_future: 'date',
    date_before_release: 'date',
    date_before_latest_payment: 'date',
    ...(typed && { invalid_amount: 'amount', amount_above_owed: 'amount' }),
  }
  const field = code && fields[code]
  return { ...(field && { field }), message, closedOff: !!code && CLOSED_OFF.includes(code) }
}

/** What to add when a write got no usable answer: it may have happened. */
export const UNSURE =
  ' It may or may not have been recorded. Try again from here: this cannot record it twice. If you close this, the loan is checked before anything else can be entered.'

/** Said instead of offering to confirm, when the figures are not of the loan the page showed. */
export const STALE =
  'This loan has changed since this page loaded. Check the schedule and payments as they are now before you enter anything else.'

/**
 * Whether the Worker's figures start from another state than the page showed when the button was
 * pressed: a new day, another total owed or, for a payment, another instalment next to pay.
 */
export function pageIsStale(
  preview: EntryPreviewResponse | PaymentPreviewResponse,
  seen: Pick<LoanLedgerResponse, 'asOf' | 'figures'>,
): boolean {
  return (
    preview.asOf !== seen.asOf ||
    preview.before.totalOwedCentavos !== seen.figures?.totalOwedCentavos ||
    ('row' in preview && preview.row.number !== payRow(seen))
  )
}

/** A write that got no answer, kept until the loan has been read again. */
export interface Unanswered {
  kind: EntryKind
  /** Of the new payment, or of the one being undone. */
  date: string
  cashCentavos: number
  /** The payment being undone; null for a payment. */
  entryId: number | null
  /** The entries the page had before the write. */
  before: number[]
  /** The amount came from the field on the row. */
  typed: boolean
}

/** Whether the loan as read now has what was sent. */
export function wasRecorded(write: Unanswered, { entries }: Pick<LoanLedgerResponse, 'entries'>): boolean {
  if (write.kind === 'undo') return !!entries.find((entry) => entry.id === write.entryId)?.reversed
  return entries.some(
    (entry) =>
      entry.type === 'payment' &&
      !write.before.includes(entry.id) &&
      entry.date === write.date &&
      entry.cashCentavos === write.cashCentavos,
  )
}

export type Outcome = 'checking' | 'recorded' | 'missing' | 'unknown'

/** What to tell the lender about a write that got no answer, and how the note looks. */
export function outcomeNote({ kind, date, cashCentavos }: Unanswered, outcome: Outcome) {
  const payment = `payment of ${pesos(cashCentavos)} dated ${calendarDate(date)}`
  const undo = kind === 'undo'
  const text: Record<Outcome, string> = {
    checking: undo ? `Checking whether the ${payment} was undone…` : `Checking whether your ${payment} was recorded…`,
    recorded: undo
      ? `Your undo was recorded: the ${payment} is undone.`
      : `Your ${payment} was recorded. Do not enter it again.`,
    missing: undo
      ? `The ${payment} has not been undone. Check the payments below before you try again.`
      : `Your ${payment} is not on this loan. Check the payments below before you enter it again.`,
    unknown: `Could not check whether ${undo ? `the ${payment} was undone` : `your ${payment} was recorded`}, so nothing new can be entered yet. Check the connection, then try again.`,
  }
  const style = { checking: '', recorded: 'ok', missing: 'warn', unknown: 'err' }[outcome]
  return { style, text: text[outcome] }
}

/** The instalment that can be paid now: the oldest with anything unpaid, on an active loan. */
export const payRow = ({ figures }: Pick<LoanLedgerResponse, 'figures'>): number | null =>
  (figures?.status === 'active' && figures.nextDue?.number) || null

/** The only payment that can be undone: the latest by date, then by the order entered. */
export function latestPayment(entries: LedgerEntry[]): LedgerEntry | null {
  let latest: LedgerEntry | null = null
  for (const entry of entries) {
    if (entry.type === 'payment' && !entry.reversed && (!latest || entry.date >= latest.date)) latest = entry
  }
  return latest
}

export function canUndo(
  { figures, entries }: Pick<LoanLedgerResponse, 'figures' | 'entries'>,
  entry: LedgerEntry,
): boolean {
  return !!figures && figures.status !== 'cancelled' && latestPayment(entries)?.id === entry.id
}

export const STATUS_WORDS: Record<LoanStatus, string> = {
  active: 'Active',
  fully_paid: 'Fully paid',
  cancelled: 'Cancelled',
}

/** What the payment does to the instalment it was entered on. */
export function rowOutcome({ row, allocation, cashCentavos }: PaymentPreviewResponse): string {
  const share = allocation.find((other) => other.number === row.number)
  const paid = share ? share.penaltyCentavos + share.interestCentavos + share.principalCentavos : 0
  if (paid < row.unpaidCentavos) {
    return `Instalment ${row.number} is left with ${pesos(row.unpaidCentavos - paid)} unpaid.`
  }
  const rest = cashCentavos - paid
  const extra = rest > 0 ? ` The other ${pesos(rest)} goes to later instalments.` : ''
  return `Instalment ${row.number} is paid in full.${extra}`
}

/** Why the total does not fall by the amount paid, or '' when it does. */
export function paymentNote({ before, after, cashCentavos }: EntryPreviewResponse): string {
  if (before.totalOwedCentavos - after.totalOwedCentavos === cashCentavos) return ''
  return 'Penalties are worked out again from the date paid, so the total owed does not fall by exactly this amount.'
}

/** Why the total does not rise by what is undone, or '' when it does. */
export function undoNote({ before, after, cashCentavos }: EntryPreviewResponse): string {
  if (after.totalOwedCentavos - before.totalOwedCentavos === cashCentavos) return ''
  return 'Penalties are worked out again without this payment, so the total owed does not rise by exactly its amount.'
}
