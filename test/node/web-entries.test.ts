// The web app's payment and undo dialogs and the due list without a browser: what is typed, what is
// sent, what is offered and the API calls.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  DueInstalment,
  DueListResponse,
  EntryPreviewResponse,
  LedgerEntry,
  LoanLedgerResponse,
  PaymentPreviewResponse,
} from '../../src/shared/api'
import {
  getDueList,
  previewPayment,
  previewUndo,
  recordPayment,
  undoPayment,
  UNEXPECTED,
  type ApiFailure,
} from '../../src/web/api'
import { dueSections } from '../../src/web/dueList'
import {
  amountError,
  canUndo,
  checkEntry,
  entryFailure,
  latestPayment,
  outcomeNote,
  pageIsStale,
  paymentNote,
  payRow,
  rowOutcome,
  undoNote,
  wasRecorded,
  type Unanswered,
} from '../../src/web/entryForm'
import { entryTitle } from '../../src/web/loanViews'

const MONEY = 'Use digits with at most two decimals, such as 1,500.00.'

const entry = (change: Partial<LedgerEntry> = {}): LedgerEntry => ({
  id: 1,
  type: 'payment',
  date: '2026-02-15',
  cashCentavos: 216_667,
  discountCentavos: 0,
  reason: null,
  reversesEntryId: null,
  reversed: false,
  allocation: null,
  ...change,
})

const figures = (status: 'active' | 'fully_paid' | 'cancelled', next: number | null = null) => ({
  figures: {
    status,
    totalOwedCentavos: 0,
    overdueCentavos: 0,
    unpaidPrincipalCentavos: 0,
    unpaidInterestCentavos: 0,
    unpaidPenaltyCentavos: 0,
    nextDue: next === null ? null : { number: next, dueDate: '2026-03-15', amountCentavos: 100 },
  },
})

const preview = (change: Partial<EntryPreviewResponse> = {}): EntryPreviewResponse => ({
  asOf: '2026-03-25',
  seq: 1,
  date: '2026-03-25',
  cashCentavos: 100_000,
  allocation: [{ number: 2, penaltyCentavos: 0, interestCentavos: 50_000, principalCentavos: 50_000 }],
  before: { status: 'active', totalOwedCentavos: 1_000_000 },
  after: { status: 'active', totalOwedCentavos: 900_000 },
  ...change,
})

const paymentPreview = (change: Partial<PaymentPreviewResponse> = {}): PaymentPreviewResponse => ({
  ...preview(),
  row: { number: 2, dueDate: '2026-03-15', unpaidCentavos: 227_500, unpaidPenaltyCentavos: 10_833 },
  ...change,
})

describe('amountError', () => {
  it.each([
    ['', 'Enter the amount received.'],
    ['  ', 'Enter the amount received.'],
    ['0', 'Enter an amount above 0.00.'],
    ['0.00', 'Enter an amount above 0.00.'],
    ['-1', MONEY],
    ['1.005', MONEY],
    ['1,00', MONEY],
    ['1e3', MONEY],
    ['999999999999999999', MONEY],
  ])('refuses "%s"', (typed, error) => {
    expect(amountError(typed)).toBe(error)
  })

  it('accepts digits, with grouped commas', () => {
    expect(amountError('1,000.5')).toBeUndefined()
    expect(amountError('0.01')).toBeUndefined()
  })
})

describe('checkEntry', () => {
  it('sends whole centavos from the digits', () => {
    expect(checkEntry('2026-03-25', '1,000.5').request).toEqual({ date: '2026-03-25', amountCentavos: 100_050 })
    expect(checkEntry('2026-03-25', '0.29').request).toEqual({ date: '2026-03-25', amountCentavos: 29 })
  })

  it('sends no amount for "Mark as paid"', () => {
    expect(checkEntry('2026-03-25', null).request).toEqual({ date: '2026-03-25' })
  })

  it('gives every problem at once', () => {
    expect(checkEntry('', '0')).toEqual({
      errors: { amount: 'Enter an amount above 0.00.', date: 'Enter the date the money was paid.' },
      request: null,
    })
    expect(checkEntry('', null).errors).toEqual({ date: 'Enter the date the money was paid.' })
  })
})

describe('entryFailure', () => {
  const refused = (code: ApiFailure['code']): ApiFailure => ({ ok: false, code, message: 'No.' })

  it.each([
    ['invalid_date', 'date'],
    ['date_in_future', 'date'],
    ['date_before_release', 'date'],
    ['date_before_latest_payment', 'date'],
    ['invalid_amount', 'amount'],
    ['amount_above_owed', 'amount'],
  ] as const)('puts %s on its field', (code, field) => {
    expect(entryFailure(refused(code), true)).toEqual({ field, message: 'No.', closedOff: false })
  })

  it('has no amount field to point at with "Mark as paid"', () => {
    expect(entryFailure(refused('amount_above_owed'), false)).toEqual({ message: 'No.', closedOff: false })
  })

  it.each([
    'loan_cancelled',
    'nothing_owed',
    'not_latest_payment',
    'entry_already_reversed',
    'entry_not_reversible',
    'not_found',
    'request_key_conflict',
  ] as const)('leaves nothing to try after %s', (code) => {
    expect(entryFailure(refused(code), true)).toEqual({ message: 'No.', closedOff: true })
  })

  it('shows the rest above the form, which stays usable', () => {
    expect(entryFailure(refused('internal_error'), true)).toEqual({ message: 'No.', closedOff: false })
    expect(entryFailure({ ok: false, message: 'Gone.' }, true)).toEqual({ message: 'Gone.', closedOff: false })
  })
})

describe('what a ledger offers', () => {
  it('offers payment on the oldest unpaid instalment of an active loan only', () => {
    expect(payRow(figures('active', 3))).toBe(3)
    expect(payRow(figures('active'))).toBeNull()
    expect(payRow(figures('fully_paid'))).toBeNull()
    expect(payRow(figures('cancelled', 1))).toBeNull()
    expect(payRow({ figures: null })).toBeNull()
  })

  it('takes the latest payment by date, then by the order entered', () => {
    const first = entry({ id: 1, date: '2026-02-20' })
    const earlier = entry({ id: 2, date: '2026-02-10' })
    const sameDay = entry({ id: 3, date: '2026-02-20' })
    expect(latestPayment([first, earlier])).toBe(first)
    expect(latestPayment([first, earlier, sameDay])).toBe(sameDay)
    expect(latestPayment([first, { ...sameDay, reversed: true }])).toBe(first)
    expect(latestPayment([entry({ type: 'reversal' })])).toBeNull()
  })

  it('offers undo on that payment alone', () => {
    const older = entry({ id: 1 })
    const newer = entry({ id: 2 })
    const entries = [older, newer]
    expect(canUndo({ ...figures('active'), entries }, newer)).toBe(true)
    expect(canUndo({ ...figures('fully_paid'), entries }, newer)).toBe(true)
    expect(canUndo({ ...figures('active'), entries }, older)).toBe(false)
    expect(canUndo({ figures: null, entries }, newer)).toBe(false)
    expect(canUndo({ ...figures('cancelled'), entries }, newer)).toBe(false)
  })

  it('names a reversal as an undone payment', () => {
    expect(entryTitle(entry({ type: 'reversal' }))).toBe('Payment undone')
  })
})

describe('what the figures say', () => {
  it('says what stays unpaid on the instalment', () => {
    expect(rowOutcome(paymentPreview())).toBe('Instalment 2 is left with ₱1,275.00 unpaid.')
  })

  it('says it is paid in full, and where any extra goes', () => {
    const share = { number: 2, penaltyCentavos: 10_833, interestCentavos: 50_000, principalCentavos: 166_667 }
    expect(rowOutcome(paymentPreview({ cashCentavos: 227_500, allocation: [share] }))).toBe(
      'Instalment 2 is paid in full.',
    )
    const next = { number: 3, penaltyCentavos: 0, interestCentavos: 100, principalCentavos: 0 }
    expect(rowOutcome(paymentPreview({ cashCentavos: 227_600, allocation: [share, next] }))).toBe(
      'Instalment 2 is paid in full. The other ₱1.00 goes to later instalments.',
    )
  })

  it('says nothing when the total moves by the amount', () => {
    expect(paymentNote(preview())).toBe('')
    expect(undoNote(preview({ after: { status: 'active', totalOwedCentavos: 1_100_000 } }))).toBe('')
  })

  it('explains a total that moves by more, as with penalties', () => {
    expect(paymentNote(preview({ after: { status: 'active', totalOwedCentavos: 890_000 } }))).toMatch(/Penalties/)
    expect(undoNote(preview({ after: { status: 'active', totalOwedCentavos: 1_110_000 } }))).toMatch(/Penalties/)
  })
})

describe('a page that is behind the loan', () => {
  const seen = (total: number, next: number | null = 2) => ({
    asOf: '2026-03-25',
    figures: { ...figures('active', next).figures, totalOwedCentavos: total },
  })

  it('accepts figures that start from what the page shows', () => {
    expect(pageIsStale(paymentPreview(), seen(1_000_000))).toBe(false)
    expect(pageIsStale(preview(), seen(1_000_000))).toBe(false)
  })

  it('is told by another instalment next to pay, as after a payment elsewhere', () => {
    expect(pageIsStale(paymentPreview(), seen(1_000_000, 1))).toBe(true)
  })

  it('is told by another total, as after part of the instalment was paid', () => {
    expect(pageIsStale(paymentPreview(), seen(1_100_000))).toBe(true)
    expect(pageIsStale(preview(), seen(900_000))).toBe(true)
  })

  it('is told by a new day', () => {
    expect(pageIsStale(paymentPreview({ asOf: '2026-03-26' }), seen(1_000_000))).toBe(true)
  })
})

describe('a write that got no answer', () => {
  const sent: Unanswered = {
    kind: 'payment',
    date: '2026-03-25',
    cashCentavos: 216_667,
    entryId: null,
    before: [1],
    typed: false,
  }
  const same = { date: '2026-03-25', cashCentavos: 216_667 }

  it('was recorded when the loan has a new payment of that amount and date', () => {
    expect(wasRecorded(sent, { entries: [entry(), entry({ id: 2, ...same })] })).toBe(true)
    // Undone since, but it did arrive.
    expect(wasRecorded(sent, { entries: [entry({ id: 2, ...same, reversed: true })] })).toBe(true)
  })

  it('was not when only an entry the page already had, or another payment, is there', () => {
    expect(wasRecorded(sent, { entries: [entry({ id: 1, ...same })] })).toBe(false)
    expect(wasRecorded(sent, { entries: [entry({ id: 2, ...same, cashCentavos: 1 })] })).toBe(false)
    expect(wasRecorded(sent, { entries: [entry({ id: 2, ...same, date: '2026-03-24' })] })).toBe(false)
  })

  it('tells an undo by the payment it was for', () => {
    const undo: Unanswered = { ...sent, kind: 'undo', entryId: 1 }
    expect(wasRecorded(undo, { entries: [entry({ reversed: true })] })).toBe(true)
    expect(wasRecorded(undo, { entries: [entry()] })).toBe(false)
  })

  it('says what became of it, naming the payment', () => {
    expect(outcomeNote(sent, 'recorded')).toEqual({
      style: 'ok',
      text: 'Your payment of ₱2,166.67 dated 25 Mar 2026 was recorded. Do not enter it again.',
    })
    expect(outcomeNote(sent, 'missing').text).toMatch(/is not on this loan/)
    expect(outcomeNote(sent, 'unknown')).toMatchObject({ style: 'err' })
    expect(outcomeNote(sent, 'unknown').text).toMatch(/^Could not check whether your payment .*nothing new can be entered/)
    expect(outcomeNote({ ...sent, kind: 'undo' }, 'recorded').text).toMatch(/is undone\.$/)
  })
})

describe('dueSections', () => {
  const row = (loanId: number, status: DueInstalment['status']): DueInstalment => ({
    loanId,
    borrowerId: 1,
    borrowerName: 'Ana',
    releaseDate: '2026-01-15',
    principalCentavos: 1_000_000,
    number: 1,
    instalmentCount: 6,
    dueDate: '2026-03-25',
    status,
    unpaidCentavos: 100,
    unpaidPenaltyCentavos: 0,
  })

  it('splits due today from overdue, keeping the order given', () => {
    const [today, overdue] = dueSections({
      asOf: '2026-03-25',
      instalments: [row(3, 'overdue'), row(1, 'overdue'), row(2, 'due_today')],
      dueTodayCentavos: 100,
      overdueCentavos: 200,
      uncalculated: [],
    })
    expect([today.title, today.totalCentavos, today.rows.map((r) => r.loanId)]).toEqual(['Due today', 100, [2]])
    expect([overdue.title, overdue.totalCentavos, overdue.rows.map((r) => r.loanId)]).toEqual(['Overdue', 200, [3, 1]])
  })
})

describe('API calls', () => {
  afterEach(() => vi.unstubAllGlobals())

  const answer = (status: number, body: unknown) => {
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), { status })))
    vi.stubGlobal('fetch', fetch)
    return fetch
  }

  const sent = (fetch: ReturnType<typeof answer>) => {
    const [path, init] = fetch.mock.calls.at(-1) as [string, RequestInit]
    return [init.method, path, init.body ? JSON.parse(init.body as string) : undefined]
  }

  const ledger: LoanLedgerResponse = {
    asOf: '2026-03-25',
    loan: {
      id: 7,
      borrower: { id: 1, name: 'Ana' },
      loanAmountCentavos: 1_000_000,
      downPaymentCentavos: 0,
      principalCentavos: 1_000_000,
      feeTotalCentavos: 0,
      moneyReleasedCentavos: 1_000_000,
      totalInterestCentavos: 300_000,
      rateBp: 500,
      termMonths: 6,
      method: 'flat',
      scheduleType: 'monthly',
      dueDays: null,
      releaseDate: '2026-01-15',
      firstDueDate: '2026-02-15',
      penaltyBp: 500,
      graceDays: 3,
      fees: [],
    },
    ...figures('active', 2),
    instalments: [],
    entries: [entry()],
    cancellation: null,
    canCancel: false,
  }

  it('previews a payment, with or without an amount, and needs the instalment in the answer', async () => {
    const fetch = answer(200, paymentPreview())
    expect(await previewPayment(7, { date: '2026-03-25' })).toEqual({ ok: true, data: paymentPreview() })
    expect(sent(fetch)).toEqual(['POST', '/api/loans/7/payments/preview', { date: '2026-03-25' }])

    answer(200, preview())
    expect(await previewPayment(7, { date: '2026-03-25', amountCentavos: 1 })).toEqual({ ok: false, message: UNEXPECTED })
  })

  it('records a payment', async () => {
    const fetch = answer(200, ledger)
    const confirmed = { date: '2026-03-25', amountCentavos: 100_000, seq: 1, requestKey: 'abcdefgh' }
    expect(await recordPayment(7, confirmed)).toEqual({ ok: true, data: ledger })
    expect(sent(fetch)).toEqual(['POST', '/api/loans/7/payments', confirmed])
  })

  it('previews and records an undo, which takes no input', async () => {
    let fetch = answer(200, preview())
    expect(await previewUndo(7, 3)).toEqual({ ok: true, data: preview() })
    expect(sent(fetch)).toEqual(['POST', '/api/loans/7/entries/3/reverse/preview', {}])

    fetch = answer(200, ledger)
    await undoPayment(7, 3, { seq: 2, requestKey: 'abcdefgh' })
    expect(sent(fetch)).toEqual(['POST', '/api/loans/7/entries/3/reverse', { seq: 2, requestKey: 'abcdefgh' }])
  })

  it('passes a refusal on, and refuses a preview of the wrong shape', async () => {
    answer(409, { error: { code: 'loan_changed', message: 'Changed.' } })
    expect(await previewUndo(7, 3)).toEqual({ ok: false, code: 'loan_changed', message: 'Changed.' })

    answer(200, { ...preview(), after: { status: 'gone', totalOwedCentavos: 1 } })
    expect(await previewUndo(7, 3)).toEqual({ ok: false, message: UNEXPECTED })
  })

  it('reads the due list and checks its shape', async () => {
    const due: DueListResponse = {
      asOf: '2026-03-25',
      instalments: [
        {
          loanId: 7,
          borrowerId: 1,
          borrowerName: 'Ana',
          releaseDate: '2026-01-15',
          principalCentavos: 1_000_000,
          number: 2,
          instalmentCount: 6,
          dueDate: '2026-03-15',
          status: 'overdue',
          unpaidCentavos: 227_500,
          unpaidPenaltyCentavos: 10_833,
        },
      ],
      dueTodayCentavos: 0,
      overdueCentavos: 227_500,
      uncalculated: [{ loanId: 9, borrowerId: 2, borrowerName: 'Ben' }],
    }
    const fetch = answer(200, due)
    expect(await getDueList()).toEqual({ ok: true, data: due })
    expect(sent(fetch)).toEqual(['GET', '/api/lender/due', undefined])

    for (const wrong of [
      { ...due, uncalculated: undefined },
      { ...due, overdueCentavos: -1 },
      { ...due, instalments: [{ ...due.instalments[0], status: 'paid' }] },
    ]) {
      answer(200, wrong)
      expect(await getDueList()).toEqual({ ok: false, message: UNEXPECTED })
    }
  })
})
