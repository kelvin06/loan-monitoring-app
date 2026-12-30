import type { LoanState } from '../src/worker/engine/replay'

export interface SeedLoan extends Omit<LoanState, 'principal' | 'instalmentCount' | 'entries'> {
  lender: string
  borrower: string
  key: string
  loanAmount: number
  downPayment: number
  principals: number[]
  entries: (Omit<LoanState['entries'][number], 'id' | 'targetId'> & { reason: string | null; targetSeq: number | null })[]
}

export function manilaToday(seconds: number): string
export function seedLoans(today: string): SeedLoan[]
export function seedLoanStatements(today: string, code: string): string[]
