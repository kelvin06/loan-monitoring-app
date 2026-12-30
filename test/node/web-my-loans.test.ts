// The borrower's screens: the two read calls, what they refuse as an answer, and the words and order
// worked out in the web app. No browser is needed.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MyLoanLedgerResponse, MyLoanListResponse, MyPayment } from '../../src/shared/api'
import { redirectFor } from '../../src/web/access'
import { getMyLoan, getMyLoans, UNEXPECTED } from '../../src/web/api'
import { entryName } from '../../src/web/loanViews'
import { noPaymentsText, paymentShares, paymentsNewestFirst, linkSuffix } from '../../src/web/myLoanViews'

function answer(status: number, body: unknown) {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

afterEach(() => vi.unstubAllGlobals())

const owner = { asOf: '2027-02-15', lenderName: 'Demo Lending', borrowerName: 'Ana Sample' }
const nextDue = { number: 2, dueDate: '2027-02-20', amountCentavos: 1000 }

const list: MyLoanListResponse = {
  ...owner,
  loans: [
    {
      id: 2,
      releaseDate: '2027-01-06',
      principalCentavos: 100000,
      figures: { status: 'active', totalOwedCentavos: 50000, overdueCentavos: 0, nextDue },
    },
    { id: 1, releaseDate: '2026-12-01', principalCentavos: 50000, figures: null },
  ],
}

const share = { number: 1, penaltyCentavos: 0, interestCentavos: 100, principalCentavos: 900 }
const payment: MyPayment = { date: '2027-02-01', cashCentavos: 1000, undone: false, allocation: [share] }

const ledger: MyLoanLedgerResponse = {
  ...owner,
  loan: {
    id: 2,
    loanAmountCentavos: 100000,
    downPaymentCentavos: 0,
    principalCentavos: 100000,
    feeTotalCentavos: 0,
    moneyReleasedCentavos: 100000,
    totalInterestCentavos: 3000,
    method: 'flat',
    rateBp: 100,
    scheduleType: 'monthly',
    dueDays: null,
    termMonths: 3,
    releaseDate: '2027-01-06',
    firstDueDate: '2027-02-06',
    penaltyBp: 500,
    graceDays: 3,
    fees: [],
  },
  figures: {
    status: 'active',
    totalOwedCentavos: 50000,
    overdueCentavos: 0,
    unpaidPrincipalCentavos: 49000,
    unpaidInterestCentavos: 1000,
    unpaidPenaltyCentavos: 0,
    nextDue,
  },
  instalments: [
    {
      number: 1,
      dueDate: '2027-02-06',
      principalCentavos: 33333,
      interestCentavos: 1000,
      totalCentavos: 34333,
      balanceCentavos: 66667,
      state: null,
    },
  ],
  payments: [payment, { ...payment, undone: true, allocation: null }],
  cancelDate: null,
}

describe('getMyLoans', () => {
  it('asks for the borrower’s own loans, with no input of its own', async () => {
    const fetch = answer(200, list)

    expect(await getMyLoans()).toEqual({ ok: true, data: list })
    expect(fetch.mock.calls[0][0]).toBe('/api/my/loans')
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'GET', cache: 'no-store', body: undefined })
  })

  it('takes a borrower with no loans', async () => {
    answer(200, { ...owner, loans: [] })

    expect((await getMyLoans()).ok).toBe(true)
  })

  it.each([
    ['no date', { ...list, asOf: undefined }],
    ['no lender name', { ...list, lenderName: undefined }],
    ['no list', { ...list, loans: undefined }],
    ['a row without figures', { ...list, loans: [{ ...list.loans[0], figures: undefined }] }],
    ['an unknown status', { ...list, loans: [{ ...list.loans[0], figures: { ...list.loans[0].figures, status: 'x' } }] }],
  ])('refuses an answer with %s', async (_name, body) => {
    answer(200, body)

    expect(await getMyLoans()).toEqual({ ok: false, message: UNEXPECTED })
  })
})

describe('getMyLoan', () => {
  it('asks for one loan by its id', async () => {
    const fetch = answer(200, ledger)

    expect(await getMyLoan(2)).toEqual({ ok: true, data: ledger })
    expect(fetch.mock.calls[0][0]).toBe('/api/my/loans/2')
  })

  it('takes a loan that cannot be calculated, and a cancelled one', async () => {
    answer(200, { ...ledger, figures: null })
    expect((await getMyLoan(2)).ok).toBe(true)

    answer(200, { ...ledger, cancelDate: '2027-02-10' })
    expect((await getMyLoan(2)).ok).toBe(true)
  })

  it.each([
    ['no terms', { ...ledger, loan: undefined }],
    ['no figures field', { ...ledger, figures: undefined }],
    ['no payments', { ...ledger, payments: undefined }],
    ['a payment without its undone mark', { ...ledger, payments: [{ ...payment, undone: undefined }] }],
    ['a payment with a broken split', { ...ledger, payments: [{ ...payment, allocation: [{ number: 1 }] }] }],
    ['no cancel date field', { ...ledger, cancelDate: undefined }],
  ])('refuses an answer with %s', async (_name, body) => {
    answer(200, body)

    expect(await getMyLoan(2)).toEqual({ ok: false, message: UNEXPECTED })
  })

  it('passes on "not found"', async () => {
    answer(404, { error: { code: 'not_found', message: 'Not found.' } })

    expect(await getMyLoan(9)).toEqual({ ok: false, code: 'not_found', message: 'Not found.' })
  })
})

describe('borrower views', () => {
  it('lists payments latest first, keyed by the order entered', () => {
    const rows = paymentsNewestFirst(ledger.payments)

    expect(rows.map((row) => [row.key, row.undone])).toEqual([
      [1, true],
      [0, false],
    ])
    expect(ledger.payments[0].undone).toBe(false)
  })

  it('shows where a payment went, and nothing for an undone one', () => {
    expect(paymentShares(payment)).toEqual([{ caption: 'Money paid, by instalment', shares: [share] }])
    expect(paymentShares({ ...payment, undone: true, allocation: null })).toEqual([])
  })

  it('promises new payments only on an active loan', () => {
    expect(noPaymentsText(ledger.figures)).toContain('will show here')
    expect(noPaymentsText({ ...ledger.figures!, status: 'cancelled' })).not.toContain('will show here')
    expect(noPaymentsText(null)).toBe('No payments recorded.')
  })

  it('names the release date and principal in each row link, and says which loan is cancelled', () => {
    const [active, unavailable] = list.loans
    const cancelled = { ...active, figures: { ...active.figures!, status: 'cancelled' as const } }

    expect(linkSuffix(active)).toBe(', loan released 6 Jan 2027, principal ₱1,000.00')
    expect(linkSuffix(unavailable)).toBe(', loan released 1 Dec 2026, principal ₱500.00')
    expect(linkSuffix(cancelled)).toBe(', loan released 6 Jan 2027, principal ₱1,000.00, cancelled')
  })

  it('gives two loans released the same day different link names', () => {
    const [first] = list.loans

    expect(linkSuffix(first)).not.toBe(linkSuffix({ ...first, id: 3, principalCentavos: 200000 }))
  })

  it('names an entry by its amount and date, so two of one date differ', () => {
    expect(entryName('Payment', '2027-02-01', 1000)).toBe('Payment of ₱10.00 dated 1 Feb 2027')
    expect(entryName('Payment', '2027-02-01', 2000)).toBe('Payment of ₱20.00 dated 1 Feb 2027')
    expect(entryName('Loan cancelled', '2027-02-01', null)).toBe('Loan cancelled dated 1 Feb 2027')
  })

  it('sends a borrower home to My loans', () => {
    const borrower = { role: 'borrower', mustChangePassword: false, email: 'b@x.y', name: 'B', lenderName: 'L' } as const

    expect(redirectFor('root', borrower)).toBe('borrower')
    expect(redirectFor('my-loan', borrower)).toBeNull()
    expect(redirectFor('my-loan', null)).toBe('sign-in')
  })
})
