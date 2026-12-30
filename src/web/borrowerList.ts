// The borrower list and loan figures as shown. The Worker works the figures out; here they are only shown.
import type { BorrowerListResponse, BorrowerLoan } from '../shared/api'
import { pesos } from './format'

// What the list was showing, so that coming back from a borrower shows it again. A search can be a
// name or an email, so it is held in memory only: never in the address, the history or storage.
let remembered = { owner: '', search: '', page: 1 }

/** `owner` is the signed-in lender's code: another lender starts from nothing. */
export function borrowerSearch(owner: string): { search: string; page: number } {
  if (remembered.owner !== owner) remembered = { owner, search: '', page: 1 }
  return remembered
}

export function forgetBorrowerSearch() {
  remembered = { owner: '', search: '', page: 1 }
}

/** Null is "cannot be calculated", which is not zero. */
export const owed = (centavos: number | null) => (centavos === null ? 'Unavailable' : pesos(centavos))

/** The line above the list. `search` is the one the answer was for. */
export function listSummary({ borrowers, total, page, pageSize }: BorrowerListResponse, search: string): string {
  const matching = search ? ` matching “${search}”` : ''
  if (!total) return search ? `No borrowers match “${search}”.` : 'No borrowers yet.'
  if (!borrowers.length) return `No borrowers on page ${page}. There are ${total}${matching}.`
  if (total > pageSize) {
    const first = (page - 1) * pageSize + 1
    return `Borrowers ${first} to ${first + borrowers.length - 1} of ${total}${matching}`
  }
  if (!search) return total === 1 ? '1 borrower' : `${total} borrowers`
  return total === 1 ? `1 borrower matches “${search}”` : `${total} borrowers match “${search}”`
}

export const lastPage = ({ total, pageSize }: BorrowerListResponse) => Math.max(1, Math.ceil(total / pageSize))

export interface Badge {
  text: 'Active' | 'Fully paid' | 'Cancelled' | 'Overdue'
  style: 'b-active' | 'b-full' | 'b-cancelled' | 'b-overdue'
}

const STATUS: Record<NonNullable<BorrowerLoan['figures']>['status'], Badge> = {
  active: { text: 'Active', style: 'b-active' },
  fully_paid: { text: 'Fully paid', style: 'b-full' },
  cancelled: { text: 'Cancelled', style: 'b-cancelled' },
}

/** The status of a loan, plus Overdue when part of it is late. None if it cannot be calculated. */
export function loanBadges(figures: BorrowerLoan['figures']): Badge[] {
  if (!figures) return []
  const status = STATUS[figures.status]
  return figures.overdueCentavos > 0 ? [status, { text: 'Overdue', style: 'b-overdue' }] : [status]
}
