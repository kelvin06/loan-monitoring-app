// The new loan form: what is typed, what is sent and what is shown. Typed values become whole numbers
// from their digits, never through a fraction. The Worker checks everything again, and it alone
// decides what needs today's date and what the schedule comes to.
import type { InterestMethod, LenderSettings, LoanTermsRequest, ScheduleType } from '../shared/api'
import { RELEASE_YEARS_MAX } from '../shared/loans'
import { GRACE_DAYS_MAX, PENALTY_BP_MAX, RATE_BP_MAX } from '../shared/settings'
import type { ApiFailure } from './api'
import {
  checkFees,
  feeFailure,
  feeRowsFrom,
  feesFrom,
  readHundredths,
  twoDecimals,
  type FeeErrors,
  type FeeRow,
} from './settingsForm'

export interface LoanForm {
  amount: string
  down: string
  rate: string
  term: string
  method: InterestMethod | ''
  schedule: ScheduleType
  day1: string
  day2: string
  /** YYYY-MM-DD as the date field gives it, or ''. */
  release: string
  first: string
  penalty: string
  grace: string
  fees: FeeRow[]
}

/** The single fields, in the order on screen. */
export type LoanField = Exclude<keyof LoanForm, 'fees'>

export type LoanErrors = Partial<Record<LoanField, string>> & {
  /** About the fee list as a whole. */
  list?: string
  fees: FeeErrors
}

/** What the lender's settings fill in; everything about the one loan is left to type. */
export function loanFormFrom(settings: LenderSettings | null): LoanForm {
  return {
    amount: '',
    down: '',
    rate: settings ? twoDecimals(settings.rateBp) : '',
    term: '',
    method: settings?.method ?? '',
    schedule: 'monthly',
    day1: '',
    day2: '',
    release: '',
    first: '',
    penalty: settings ? twoDecimals(settings.penaltyBp) : '',
    grace: settings ? String(settings.graceDays) : '',
    fees: settings ? feeRowsFrom(settings.fees) : [],
  }
}

/** What is in the form, without the row keys: two forms that read the same have nothing to lose. */
export const loanTyped = ({ fees, ...fields }: LoanForm) =>
  JSON.stringify([Object.values(fields), fees.map((fee) => [fee.name, fee.kind, fee.value])])

/** Today in Manila by this device's clock, for the warning while typing. The Worker's day is the one that counts. */
export const manilaToday = (now = Date.now()) => new Date(now + 8 * 3_600_000).toISOString().slice(0, 10)

/**
 * The warning about a past release date, or ''. Not for a date the Worker refuses as too old: that one
 * cannot be saved.
 */
export function releaseWarning(release: string, today = manilaToday()): string {
  const oldest = `${Number(today.slice(0, 4)) - RELEASE_YEARS_MAX}${today.slice(4)}`
  return release >= oldest && release < today ? PAST_RELEASE : ''
}

const AMOUNT_MAX = 1_000_000_000
const PRINCIPAL_MIN = 10_000
const PRINCIPAL_MAX = 100_000_000

export const PAST_RELEASE =
  'This release date is in the past. Instalments whose penalty date has already passed will show a penalty until payments dated in time are recorded. You can still save.'

const MESSAGES = {
  amountMissing: 'Enter the loan amount.',
  amountMax: 'The loan amount can be at most ₱10,000,000.00.',
  amountRefused: 'Enter a loan amount above 0, at most ₱10,000,000.00, with at most two decimals.',
  money: 'Use digits with at most two decimals, such as 25,000.00.',
  down: 'The down payment must be 0.00 or more and less than the loan amount.',
  principal:
    'The principal (loan amount minus down payment) must be from ₱100.00 to ₱1,000,000.00. Change the loan amount or the down payment.',
  rate: 'The monthly rate must be from 0.00% to 20.00%.',
  percentShape: 'Use digits with at most two decimals, such as 2.50.',
  term: 'The term must be a whole number of months from 1 to 60.',
  method: 'Choose an interest method.',
  schedule: 'Choose a payment schedule.',
  day: 'Enter a day of the month from 1 to 31.',
  sameDays: 'Choose two different due days.',
  lateDays: 'Both days are 28 or higher, so they can fall on the same date. Make one of them 27 or lower.',
  dueDays: 'Check the two due days of the month.',
  releaseMissing: 'Enter the release date.',
  releaseFuture: 'The release date cannot be in the future. Choose today or an earlier date.',
  releaseOld: 'The release date can be at most 5 years before today. Check the year.',
  firstMissing: 'Enter the first due date.',
  firstNotAfter: 'The first due date must be after the release date.',
  firstFar: 'The first due date can be at most 60 days after the release date. Choose an earlier date.',
  firstNotDueDay: 'The first due date must fall on one of the two due days.',
  date: 'Enter a date that exists.',
  penalty: 'The penalty must be from 0.00% to 25.00%.',
  grace: 'Grace days must be a whole number from 0 to 30.',
  fees: 'Fees must total less than the principal. Lower or remove a fee.',
  noPrincipalPart:
    'This loan cannot be saved: an instalment would have no principal after rounding. Raise the amount or shorten the term.',
  negativeInterest:
    'This loan cannot be saved: after rounding, the last instalment would have negative interest. Raise the rate or shorten the term.',
}

function percentError(text: string, max: number, missing: string, outside: string): string | undefined {
  if (!text.trim()) return missing
  const value = readHundredths(text)
  if (value === null) return MESSAGES.percentShape
  if (value > max) return outside
}

/** Digits only, from `min` to `max`. */
const isCount = (text: string, min: number, max: number) =>
  /^\d+$/.test(text.trim()) && Number(text) >= min && Number(text) <= max

function moneyErrors(form: LoanForm, errors: LoanErrors) {
  const amount = readHundredths(form.amount, true)
  if (!form.amount.trim()) errors.amount = MESSAGES.amountMissing
  else if (amount === null) errors.amount = MESSAGES.money
  else if (amount > AMOUNT_MAX) errors.amount = MESSAGES.amountMax

  const down = form.down.trim() ? readHundredths(form.down, true) : 0
  if (down === null) errors.down = MESSAGES.money
  if (errors.amount || down === null) return
  if (down > 0 && down >= amount!) errors.down = MESSAGES.down
  else if (amount! - down < PRINCIPAL_MIN || amount! - down > PRINCIPAL_MAX) errors.amount = MESSAGES.principal
}

function dueDayErrors(form: LoanForm, errors: LoanErrors) {
  if (!isCount(form.day1, 1, 31)) errors.day1 = MESSAGES.day
  if (!isCount(form.day2, 1, 31)) errors.day2 = MESSAGES.day
  if (errors.day1 || errors.day2) return
  const [first, second] = [Number(form.day1), Number(form.day2)]
  if (first === second) errors.day2 = MESSAGES.sameDays
  else if (first >= 28 && second >= 28) errors.day2 = MESSAGES.lateDays
}

/** Whether the release date is today or in the future is left to the Worker: this device's clock may be wrong. */
function dateErrors(form: LoanForm, errors: LoanErrors) {
  if (!form.release) errors.release = MESSAGES.releaseMissing
  if (!form.first) errors.first = MESSAGES.firstMissing
  if (!form.release || !form.first) return
  const days = (Date.parse(form.first) - Date.parse(form.release)) / 86_400_000
  if (days < 1) errors.first = MESSAGES.firstNotAfter
  else if (days > 60) errors.first = MESSAGES.firstFar
}

/** Every problem at once, or what to send if there is none. */
export function checkLoan(form: LoanForm): { errors: LoanErrors; request: LoanTermsRequest | null } {
  const errors: LoanErrors = { fees: {} }
  moneyErrors(form, errors)
  errors.rate = percentError(form.rate, RATE_BP_MAX, 'Enter the monthly rate.', MESSAGES.rate)
  if (!form.term.trim()) errors.term = 'Enter the term in months.'
  else if (!isCount(form.term, 1, 60)) errors.term = MESSAGES.term
  if (!form.method) errors.method = MESSAGES.method
  if (form.schedule === 'semi_monthly') dueDayErrors(form, errors)
  dateErrors(form, errors)
  errors.penalty = percentError(form.penalty, PENALTY_BP_MAX, 'Enter the penalty, or 0 for none.', MESSAGES.penalty)
  if (!form.grace.trim()) errors.grace = 'Enter the grace days, or 0 for none.'
  else if (!isCount(form.grace, 0, GRACE_DAYS_MAX)) errors.grace = MESSAGES.grace
  const fees = checkFees(form.fees)
  errors.list = fees.list
  errors.fees = fees.fees

  const { method, schedule } = form
  const { fees: rows, ...rest } = errors
  if (!method || Object.keys(rows).length || Object.values(rest).some(Boolean)) return { errors, request: null }
  return {
    errors,
    request: {
      loanAmountCentavos: readHundredths(form.amount, true)!,
      downPaymentCentavos: form.down.trim() ? readHundredths(form.down, true)! : 0,
      rateBp: readHundredths(form.rate)!,
      termMonths: Number(form.term.trim()),
      method,
      scheduleType: schedule,
      dueDays: schedule === 'semi_monthly' ? [Number(form.day1), Number(form.day2)] : null,
      releaseDate: form.release,
      firstDueDate: form.first,
      penaltyBp: readHundredths(form.penalty)!,
      graceDays: Number(form.grace.trim()),
      fees: feesFrom(form.fees),
    },
  }
}

/** A copy that later typing does not reach, for telling what changed. */
export const copyOfLoan = (form: LoanForm): LoanForm => ({ ...form, fees: form.fees.map((fee) => ({ ...fee })) })

/** The errors to drop when a field changes: its own, and those that compare another field with it. */
const STALE: Record<LoanField, LoanField[]> = {
  amount: ['amount', 'down'],
  down: ['down', 'amount'],
  rate: ['rate'],
  term: ['term'],
  method: ['method'],
  schedule: ['schedule', 'day1', 'day2', 'first'],
  day1: ['day1', 'day2', 'first'],
  day2: ['day2', 'day1', 'first'],
  release: ['release', 'first'],
  first: ['first'],
  penalty: ['penalty'],
  grace: ['grace'],
}

/**
 * The errors still worth showing once the form has gone from `before` to `after`. A field's own error
 * goes when it is edited. One on another field goes only if the edit may have settled it: it stays
 * while the check still says the same.
 */
export function withoutStale(errors: LoanErrors, before: LoanForm, after: LoanForm): LoanErrors {
  const now = checkLoan(after).errors
  const left: LoanErrors = { ...errors, fees: {} }
  for (const field of Object.keys(STALE) as LoanField[]) {
    if (before[field] === after[field]) continue
    for (const stale of STALE[field]) {
      // Only the Worker checks this, and the release date has no part in it.
      if (field === 'release' && left[stale] === MESSAGES.firstNotDueDay) continue
      if (stale === field || left[stale] !== now[stale]) delete left[stale]
    }
  }

  const was = new Map(before.fees.map((fee) => [fee.key, fee]))
  const removed = before.fees.some((fee) => !after.fees.some((row) => row.key === fee.key))
  const added = after.fees.some((fee) => !was.has(fee.key))
  const renamed = after.fees.some((fee) => was.has(fee.key) && was.get(fee.key)!.name !== fee.name)
  const revalued = (fee: FeeRow) => {
    const old = was.get(fee.key)
    return !!old && (old.value !== fee.value || old.kind !== fee.kind)
  }
  for (const fee of after.fees) {
    const error = errors.fees[fee.key]
    if (!error) continue
    const old = was.get(fee.key)
    // A duplicate name is between two rows, so another row's edit or removal may settle it.
    const settled = (renamed || removed) && error.name !== now.fees[fee.key]?.name
    const name = old?.name !== fee.name || settled ? undefined : error.name
    const value = revalued(fee) ? undefined : error.value
    if (name || value) left.fees[fee.key] = { name, value }
  }

  // The fees are measured against the principal.
  const money = before.amount !== after.amount || before.down !== after.down || removed || after.fees.some(revalued)
  // Fees that total too much stay so when one is added or renamed.
  if (left.list === MESSAGES.fees ? money : (money || renamed || added) && left.list !== now.list) delete left.list
  return left
}

/** Refusals about one field. */
const FIELD_OF: Partial<Record<NonNullable<ApiFailure['code']>, [LoanField | 'list', string]>> = {
  invalid_loan_amount: ['amount', MESSAGES.amountRefused],
  invalid_down_payment: ['down', MESSAGES.down],
  invalid_principal: ['amount', MESSAGES.principal],
  invalid_rate: ['rate', MESSAGES.rate],
  invalid_term: ['term', MESSAGES.term],
  invalid_method: ['method', MESSAGES.method],
  invalid_schedule_type: ['schedule', MESSAGES.schedule],
  invalid_due_days: ['day1', MESSAGES.dueDays],
  invalid_date: ['release', MESSAGES.date],
  release_in_future: ['release', MESSAGES.releaseFuture],
  release_too_old: ['release', MESSAGES.releaseOld],
  first_due_out_of_range: ['first', MESSAGES.firstFar],
  first_due_not_due_day: ['first', MESSAGES.firstNotDueDay],
  invalid_penalty: ['penalty', MESSAGES.penalty],
  invalid_grace_days: ['grace', MESSAGES.grace],
  fees_too_high: ['list', MESSAGES.fees],
}

/** A refused preview or save: the field it is about, or the message to show above the form. */
export function loanFailure(failure: ApiFailure, rows: FeeRow[]): { errors: LoanErrors; message: string } {
  const { code, message } = failure
  const at = code && FIELD_OF[code]
  if (at) return { errors: { fees: {}, [at[0]]: at[1] }, message: '' }
  const fees = feeFailure(failure, rows)
  if (fees) return { errors: fees, message: '' }
  if (code === 'invalid_fee') return { errors: { fees: {}, list: message }, message: '' }
  if (code === 'principal_part_not_positive') return { errors: { fees: {} }, message: MESSAGES.noPrincipalPart }
  if (code === 'negative_interest') return { errors: { fees: {} }, message: MESSAGES.negativeInterest }
  return { errors: { fees: {} }, message }
}
