// What the admin sees of one lender's loans (U7): a count and two sums, nothing about borrowers.
import type { LenderTotals } from '../../shared/api'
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
