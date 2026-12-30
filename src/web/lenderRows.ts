// The admin's lender rows and the loan totals on them. The Worker works the totals out; here they are only shown.
import type { LenderSummary, LenderTotals } from '../shared/api'
import { pesos } from './format'

/** A row on screen. `totals` is missing until a list has answered for this lender. */
export type LenderRow = LenderSummary & { totals?: LenderTotals | null }

/** Puts the answer to a write into the rows. It carries no totals, so the row keeps the ones it had. */
export function putLender(rows: LenderRow[], lender: LenderSummary): void {
  const at = rows.findIndex((row) => row.id === lender.id)
  if (at === -1) rows.push(lender)
  else rows[at] = { ...lender, totals: rows[at].totals }
}

/** `unavailable`: these loans cannot be calculated. `missing`: no list has given this row's totals yet. */
export type Figure = { label: string; text: string; state: 'known' | 'unavailable' | 'missing' }

/** The three totals of a row, in the order of the columns. Neither of the last two states is a zero. */
export function lenderFigures(totals: LenderRow['totals']): Figure[] {
  const figure = (label: string, value: (known: LenderTotals) => string): Figure => {
    if (totals === undefined) return { label, text: '–', state: 'missing' }
    if (totals === null) return { label, text: 'Unavailable', state: 'unavailable' }
    return { label, text: value(totals), state: 'known' }
  }
  return [
    figure('Active loans', (known) => String(known.activeLoans)),
    figure('Principal outstanding', (known) => pesos(known.principalOutstandingCentavos)),
    figure('Overdue amount', (known) => pesos(known.overdueCentavos)),
  ]
}
