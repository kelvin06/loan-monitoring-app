// The borrower's loans and ledger as shown. The Worker works the figures out; here they are only shown.
import type { LedgerShare, MyLoanLedgerResponse, MyLoanListItem, MyPayment } from '../shared/api'
import { calendarDate, pesos } from './format'

/**
 * Tells loans apart for someone hearing the links, which all carry the lender's name. A wrong loan is
 * cancelled and entered again, often with the same date and amount, so a cancelled one says so.
 */
export const linkSuffix = ({ releaseDate, principalCentavos, figures }: MyLoanListItem) =>
  `, loan released ${calendarDate(releaseDate)}, principal ${pesos(principalCentavos)}` +
  (figures?.status === 'cancelled' ? ', cancelled' : '')

/**
 * Latest first. A payment has no id, so its place in the order entered, which never changes, is the
 * key.
 */
export const paymentsNewestFirst = (payments: MyPayment[]): (MyPayment & { key: number })[] =>
  payments.map((payment, key) => ({ ...payment, key })).reverse()

/** Where a payment went, for the history. Nothing for an undone one. */
export const paymentShares = ({ allocation }: MyPayment): { caption: string; shares: LedgerShare[] }[] =>
  allocation?.length ? [{ caption: 'Money paid, by instalment', shares: allocation }] : []

/** What the empty history says. More can only be paid on an active loan. */
export const noPaymentsText = (figures: MyLoanLedgerResponse['figures']) => {
  if (!figures) return 'No payments recorded.'
  if (figures.status !== 'active') return 'No payments recorded. This loan takes no payments.'
  return 'No payments yet. Payments your lender records will show here.'
}
