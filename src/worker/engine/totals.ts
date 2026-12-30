// Figures made from replayed loans: what the admin sees of one lender's loans (U7), and what a lender
// sees of one borrower's.
import type { BorrowerLoan, LenderTotals } from '../../shared/api'
import { sum } from './money'
import { replayLoan, type LoanState } from './replay'

/** Throws InconsistentLoan if any one loan cannot be calculated: there are no partial figures. */
export function lenderTotals(loans: LoanState[], asOf: string): LenderTotals {
  const active = loans.map((loan) => replayLoan(loan, asOf)).filter((loan) => loan.status === 'active')
  return {
    activeLoans: active.length,
    principalOutstandingCentavos: sum(active.map((loan) => loan.unpaidPrincipal)),
    // Only an Active loan can have anything Overdue.
    overdueCentavos: sum(active.map((loan) => loan.overdue)),
  }
}

/** One loan's status and amounts. Throws InconsistentLoan. */
export function loanFigures(loan: LoanState, asOf: string): NonNullable<BorrowerLoan['figures']> {
  const { status, totalOwed, overdue } = replayLoan(loan, asOf)
  return { status, totalOwedCentavos: totalOwed, overdueCentavos: overdue }
}

/** Total owed over the active loans; null if any one loan could not be calculated. */
export function totalOwedOf(figures: BorrowerLoan['figures'][]): number | null {
  if (figures.includes(null)) return null
  return sum(figures.map((loan) => (loan!.status === 'active' ? loan!.totalOwedCentavos : 0)))
}
