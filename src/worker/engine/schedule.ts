// A new loan: its limits and refusals, fees and schedule (docs/loan-rules.md).
import { RELEASE_YEARS_MAX } from '../../shared/loans'
import { hasVisible } from '../../shared/text'
import { dayInMonth, dayNumber, parseDate, type DateParts } from './dates'
import { basisPointsOf, halfUp, isBetween, sum } from './money'
import { refuse, type Refused, type ScheduleRefusal } from './refusal'

export type Method = 'flat' | 'diminishing'
export type ScheduleType = 'monthly' | 'semi_monthly'

export type FeeInput =
  | { name: string; kind: 'fixed'; amount: number }
  | { name: string; kind: 'percent'; percentBp: number }

/** Money in centavos, rates in basis points. */
export interface LoanTerms {
  loanAmount: number
  downPayment: number
  /** Monthly rate. */
  rateBp: number
  termMonths: number
  method: Method
  scheduleType: ScheduleType
  /** Semi-monthly only: two days of the month, in either order. */
  dueDays?: [number, number] | null
  releaseDate: string
  firstDueDate: string
  penaltyBp: number
  graceDays: number
  fees: FeeInput[]
}

export interface ScheduledInstalment {
  number: number
  dueDate: string
  principal: number
  interest: number
  total: number
  /** Principal left in the schedule after this instalment. Payments do not change it. */
  balance: number
}

export interface LoanPlan {
  principal: number
  fees: { name: string; kind: 'fixed' | 'percent'; percentBp: number | null; amount: number }[]
  feeTotal: number
  moneyReleased: number
  instalmentCount: number
  totalInterest: number
  /** Smaller day first; null for monthly. */
  dueDays: [number, number] | null
  /** The screen warns about a release date in the past. */
  releaseIsPast: boolean
  instalments: ScheduledInstalment[]
}

export type PlanResult = { ok: true; plan: LoanPlan } | Refused<ScheduleRefusal>

interface Part {
  principal: number
  interest: number
}

function flatParts(principal: number, rateBp: number, months: number, n: number): Part[] {
  const interest = Number(halfUp(BigInt(principal) * BigInt(rateBp) * BigInt(months), 10_000n))
  const each = {
    principal: Number(halfUp(BigInt(principal), BigInt(n))),
    interest: Number(halfUp(BigInt(interest), BigInt(n))),
  }
  const last = { principal: principal - (n - 1) * each.principal, interest: interest - (n - 1) * each.interest }
  return Array.from({ length: n }, (_, i) => (i < n - 1 ? { ...each } : last))
}

/** Null if the balance would be used up before the last instalment, or a principal part is not above zero. */
function diminishingParts(principal: number, rateBp: number, periodsPerMonth: 1 | 2, n: number): Part[] | null {
  const rate = BigInt(rateBp)
  const whole = 10_000n * BigInt(periodsPerMonth)
  const P = BigInt(principal)
  const count = BigInt(n)
  // A = P r / (1 - (1 + r)^-n) with r = rate / whole, as one exact fraction.
  const grown = (whole + rate) ** count
  const payment = rate === 0n ? halfUp(P, count) : halfUp(P * rate * grown, whole * (grown - whole ** count))

  const parts: Part[] = []
  let balance = P
  for (let number = 1; number <= n; number++) {
    if (balance <= 0n) return null
    const interest = halfUp(balance * rate, whole)
    const part = number < n ? payment - interest : balance
    if (part <= 0n) return null
    balance -= part
    parts.push({ principal: Number(part), interest: Number(interest) })
  }
  return parts
}

/** `dueDays` is null for monthly, which keeps the day of the first due date. */
function dueDates(first: DateParts, dueDays: [number, number] | null, n: number): string[] {
  if (!dueDays) return Array.from({ length: n }, (_, i) => dayInMonth(first, i, first.day))
  const start = dayInMonth(first, 0, first.day)
  const dates: string[] = []
  for (let month = 0; dates.length < n; month++) {
    for (const day of dueDays) {
      const date = dayInMonth(first, month, day)
      if (date >= start && dates.length < n) dates.push(date)
    }
  }
  return dates
}

/** The two days in order, or null: not days, the same day, or both 28 or higher (they could meet). */
function sortedDueDays(days: unknown): [number, number] | null {
  if (!Array.isArray(days) || days.length !== 2 || !days.every((day) => isBetween(day, 1, 31))) return null
  const [low, high] = [...(days as [number, number])].sort((a, b) => a - b)
  return low === high || low! >= 28 ? null : [low!, high!]
}

function validFee(fee: FeeInput): boolean {
  if (typeof fee?.name !== 'string' || !hasVisible(fee.name)) return false
  if (fee.kind === 'fixed') return isBetween(fee.amount, 1, Number.MAX_SAFE_INTEGER)
  return fee.kind === 'percent' && isBetween(fee.percentBp, 1, 10_000)
}

/** The whole loan as it would be saved, or the first thing that is wrong with it. `asOf` is today in Manila. */
export function planLoan(terms: LoanTerms, asOf: string): PlanResult {
  const { loanAmount, downPayment, rateBp, termMonths, method, scheduleType } = terms
  const today = parseDate(asOf)
  if (!today) throw new RangeError('asOf is not a date')

  if (!isBetween(loanAmount, 1, 1_000_000_000)) return refuse('invalid_loan_amount')
  if (!isBetween(downPayment, 0, loanAmount - 1)) return refuse('invalid_down_payment')
  const principal = loanAmount - downPayment
  if (!isBetween(principal, 10_000, 100_000_000)) return refuse('invalid_principal')
  if (!isBetween(rateBp, 0, 2000)) return refuse('invalid_rate')
  if (!isBetween(termMonths, 1, 60)) return refuse('invalid_term')
  if (method !== 'flat' && method !== 'diminishing') return refuse('invalid_method')
  if (scheduleType !== 'monthly' && scheduleType !== 'semi_monthly') return refuse('invalid_schedule_type')
  if (!isBetween(terms.penaltyBp, 0, 2500)) return refuse('invalid_penalty')
  if (!isBetween(terms.graceDays, 0, 30)) return refuse('invalid_grace')

  if (terms.fees.length > 10) return refuse('too_many_fees')
  if (!terms.fees.every(validFee)) return refuse('invalid_fee')
  const fees = terms.fees.map((fee) => ({
    name: fee.name,
    kind: fee.kind,
    percentBp: fee.kind === 'percent' ? fee.percentBp : null,
    amount: fee.kind === 'percent' ? basisPointsOf(principal, fee.percentBp) : fee.amount,
  }))
  // Each fee alone first, so that the sum stays a safe integer.
  if (fees.some((fee) => fee.amount >= principal)) return refuse('fees_too_high')
  const feeTotal = sum(fees.map((fee) => fee.amount))
  if (feeTotal >= principal) return refuse('fees_too_high')

  const release = parseDate(terms.releaseDate)
  const first = parseDate(terms.firstDueDate)
  if (!release || !first) return refuse('invalid_date')
  if (terms.releaseDate > asOf) return refuse('release_in_future')
  // The same day that many years back, or that month's last day (29 Feb).
  if (terms.releaseDate < dayInMonth(today, -12 * RELEASE_YEARS_MAX, today.day)) return refuse('release_too_old')
  if (!isBetween(dayNumber(first) - dayNumber(release), 1, 60)) return refuse('first_due_out_of_range')

  let dueDays: [number, number] | null = null
  if (scheduleType === 'semi_monthly') {
    dueDays = sortedDueDays(terms.dueDays)
    if (!dueDays) return refuse('invalid_due_days')
    // One of the two days, or the month's last day standing for a later one.
    if (!dueDays.some((day) => dayInMonth(first, 0, day) === terms.firstDueDate)) return refuse('first_due_not_due_day')
  } else if (terms.dueDays != null) {
    return refuse('invalid_due_days')
  }

  const periods = scheduleType === 'monthly' ? 1 : 2
  const n = termMonths * periods
  const parts =
    method === 'flat'
      ? flatParts(principal, rateBp, termMonths, n)
      : diminishingParts(principal, rateBp, periods, n)
  if (!parts || parts.some((part) => part.principal <= 0)) return refuse('principal_part_not_positive')
  if (parts.some((part) => part.interest < 0)) return refuse('negative_interest')

  const dates = dueDates(first, dueDays, n)
  let balance = principal
  const instalments = parts.map((part, i) => {
    balance -= part.principal
    return { number: i + 1, dueDate: dates[i]!, ...part, total: part.principal + part.interest, balance }
  })

  return {
    ok: true,
    plan: {
      principal,
      fees,
      feeTotal,
      moneyReleased: principal - feeTotal,
      instalmentCount: n,
      totalInterest: sum(parts.map((part) => part.interest)),
      dueDays,
      releaseIsPast: terms.releaseDate < asOf,
      instalments,
    },
  }
}
