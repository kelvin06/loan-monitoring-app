// Loans as shown: the list and its search, statuses and the words for the terms. The Worker works the
// figures out; here they are only shown.
import type {
  InstalmentStatus,
  InterestMethod,
  LedgerEntry,
  LoanListResponse,
  LoanStatus,
  ScheduleType,
} from '../shared/api'
import { cleanedCancelReason, CANCEL_REASON_MAX } from '../shared/loans'
import { hasVisible } from '../shared/text'
import { calendarDate, percent, pesos } from './format'

export interface LoanQuery {
  search: string
  status: LoanStatus | ''
  page: number
}

// What the list was showing, so that coming back from a loan shows it again. A search can be a name or
// an email, so it is held in memory only: never in the address, the history or storage.
let remembered: LoanQuery & { owner: string } = { owner: '', search: '', status: '', page: 1 }

/** `owner` is the signed-in lender's code: another lender starts from nothing. */
export function loanSearch(owner: string): LoanQuery {
  if (remembered.owner !== owner) remembered = { owner, search: '', status: '', page: 1 }
  return remembered
}

export function forgetLoanSearch() {
  remembered = { owner: '', search: '', status: '', page: 1 }
}

export const STATUS_FILTERS: { value: LoanStatus | ''; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'fully_paid', label: 'Fully paid' },
  { value: 'cancelled', label: 'Cancelled' },
]

const statusWords: Record<LoanStatus, string> = { active: 'active', fully_paid: 'fully paid', cancelled: 'cancelled' }

/** The line above the list. `search` and `status` are those the answer was for. */
export function loanListSummary(
  { loans, total, page, pageSize }: LoanListResponse,
  { search, status }: Pick<LoanQuery, 'search' | 'status'>,
): string {
  const kind = status ? `${statusWords[status]} ` : ''
  const count = total === 1 ? `1 ${kind}loan` : `${total} ${kind}loans`
  const matching = search ? ` for “${search}”` : ''
  if (!total) return `No ${kind}loans${matching}.`
  if (!loans.length) return `No loans on page ${page}. There are ${count}${matching}.`
  if (total > pageSize) {
    const first = (page - 1) * pageSize + 1
    return `Loans ${first} to ${first + loans.length - 1} of ${count}${matching}`
  }
  return `${count}${matching}`
}

export const pageCount = ({ total, pageSize }: LoanListResponse) => Math.max(1, Math.ceil(total / pageSize))

export const INSTALMENT_BADGES: Record<InstalmentStatus, { text: string; style: string }> = {
  paid: { text: 'Paid', style: 'b-paid' },
  overdue: { text: 'Overdue', style: 'b-overdue' },
  due_today: { text: 'Due today', style: 'b-due' },
  partial: { text: 'Partial', style: 'b-partial' },
  upcoming: { text: 'Upcoming', style: 'b-upcoming' },
}

export const METHOD_WORDS: Record<InterestMethod, string> = { flat: 'flat', diminishing: 'diminishing balance' }

export const rateText = (rateBp: number, method: InterestMethod) => `${percent(rateBp)}, ${METHOD_WORDS[method]}`

/** For example "Semi-monthly on days 15 and 30, 6 months". */
export function scheduleText(scheduleType: ScheduleType, dueDays: [number, number] | null | undefined, months: number) {
  const term = months === 1 ? '1 month' : `${months} months`
  if (scheduleType === 'monthly') return `Monthly, ${term}`
  const days = dueDays ? [...dueDays].sort((a, b) => a - b) : null
  return `Semi-monthly${days ? ` on days ${days[0]} and ${days[1]}` : ''}, ${term}`
}

export const penaltyText = (penaltyBp: number, graceDays: number) =>
  `${percent(penaltyBp)} after ${graceDays === 1 ? '1 grace day' : `${graceDays} grace days`}`

const ENTRY_WORDS: Record<LedgerEntry['type'], string> = {
  payment: 'Payment',
  payoff: 'Payoff',
  reversal: 'Payment undone',
  cancel: 'Loan cancelled',
}

export const entryTitle = ({ type }: LedgerEntry) => ENTRY_WORDS[type]

/** An entry said in full, to tell apart the controls of two entries of one date. */
export const entryName = (title: string, date: string, cashCentavos: number | null) =>
  `${title}${cashCentavos === null ? '' : ` of ${pesos(cashCentavos)}`} dated ${calendarDate(date)}`

/** What a reversal undid, for example "Undoes the payment dated 6 Jan 2027". */
export function reversalText(entry: LedgerEntry, entries: LedgerEntry[]): string {
  const target = entries.find((other) => other.id === entry.reversesEntryId)
  return target ? `Undoes the ${ENTRY_WORDS[target.type].toLowerCase()} dated ${calendarDate(target.date)}` : ''
}

/** What is wrong with a typed cancel reason, if anything. */
export function reasonError(typed: string): string | undefined {
  if (cleanedCancelReason(typed) !== null) return
  if (!hasVisible(typed)) return 'Enter a reason for cancelling.'
  if ([...typed.trim().replace(/\r\n?/g, '\n')].length > CANCEL_REASON_MAX) {
    return `Use a reason of ${CANCEL_REASON_MAX} characters or fewer.`
  }
  return 'Remove the tab or other hidden characters from the reason.'
}
