// A borrower's own loans, to read only. HTTP is in routes/my.ts, SQL in data.ts. The figures are the
// lender's own (loans.ts). Every response is built field by field (docs/data-model.md, "Borrower
// responses"), so that a field added to the lender's ledger does not reach a borrower by itself.
import type { MyLoanLedgerResponse, MyLoanListResponse } from '../shared/api'
import { ownProfile, readOwnLoan, readOwnLoans, type Ctx } from './data'
import { ledger, listFigures, replayed } from './loans'
import { done, fail, type Result } from './rules'

/** The only names a borrower is told: their own and their lender's. */
async function names(db: D1Database, ctx: Ctx) {
  const profile = (await ownProfile(db, ctx))!
  return { lenderName: profile.lender_name!, borrowerName: profile.borrower_name! }
}

export async function listMyLoans(db: D1Database, ctx: Ctx, today: string): Promise<MyLoanListResponse> {
  const loans = await readOwnLoans(db, ctx)
  return {
    asOf: today,
    ...(await names(db, ctx)),
    loans: loans.map(({ id, releaseDate, principalCentavos, state }) => ({
      id,
      releaseDate,
      principalCentavos,
      figures: listFigures(replayed(id, state, today)),
    })),
  }
}

export async function viewMyLoan(
  db: D1Database,
  ctx: Ctx,
  loanId: number,
  today: string,
): Promise<Result<MyLoanLedgerResponse>> {
  const record = await readOwnLoan(db, ctx, loanId)
  if (!record) return fail('not_found')
  const { loan, figures, instalments, entries, cancellation } = ledger(record, today)
  return done({
    asOf: today,
    ...(await names(db, ctx)),
    loan: {
      id: loan.id,
      loanAmountCentavos: loan.loanAmountCentavos,
      downPaymentCentavos: loan.downPaymentCentavos,
      principalCentavos: loan.principalCentavos,
      feeTotalCentavos: loan.feeTotalCentavos,
      moneyReleasedCentavos: loan.moneyReleasedCentavos,
      totalInterestCentavos: loan.totalInterestCentavos,
      rateBp: loan.rateBp,
      termMonths: loan.termMonths,
      method: loan.method,
      scheduleType: loan.scheduleType,
      dueDays: loan.dueDays,
      releaseDate: loan.releaseDate,
      firstDueDate: loan.firstDueDate,
      penaltyBp: loan.penaltyBp,
      graceDays: loan.graceDays,
      fees: loan.fees,
    },
    figures,
    instalments,
    payments: entries
      .filter((entry) => entry.type === 'payment')
      .map((entry) => ({
        date: entry.date,
        cashCentavos: entry.cashCentavos,
        undone: entry.reversed,
        allocation: entry.allocation && entry.allocation.cash,
      })),
    cancelDate: cancellation && cancellation.date,
  })
}
