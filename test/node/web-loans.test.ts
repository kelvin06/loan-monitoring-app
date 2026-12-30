// The web app's loan screens without a browser: the new loan form, what is shown and the API calls.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LenderSettings, LoanLedgerResponse, LoanListResponse, LoanPreviewResponse } from '../../src/shared/api'
import { cancelLoan, createLoan, getLoan, previewLoan, searchLoans, UNEXPECTED, type ApiFailure } from '../../src/web/api'
import { percent } from '../../src/web/format'
import {
  checkLoan,
  copyOfLoan,
  loanFailure,
  loanFormFrom,
  loanTyped,
  manilaToday,
  PAST_RELEASE,
  releaseWarning,
  withoutStale,
  type LoanErrors,
  type LoanForm,
} from '../../src/web/loanForm'
import {
  forgetLoanSearch,
  loanListSummary,
  loanSearch,
  pageCount,
  reasonError,
  reversalText,
  scheduleText,
} from '../../src/web/loanViews'
import { feeRow } from '../../src/web/settingsForm'

const settings: LenderSettings = {
  method: 'diminishing',
  rateBp: 350,
  penaltyBp: 500,
  graceDays: 3,
  fees: [{ name: 'Document fee', kind: 'fixed', amountCentavos: 15_000 }],
}

const filled = (change: Partial<LoanForm> = {}): LoanForm => ({
  ...loanFormFrom(null),
  amount: '25,333.00',
  down: '5,000',
  rate: '2',
  term: '6',
  method: 'flat',
  release: '2026-04-10',
  first: '2026-05-10',
  penalty: '5',
  grace: '3',
  ...change,
})

describe('loanFormFrom', () => {
  it('fills nothing in before settings are saved, apart from the monthly schedule', () => {
    expect(loanFormFrom(null)).toMatchObject({ amount: '', rate: '', method: '', penalty: '', grace: '', fees: [] })
    expect(loanFormFrom(null).schedule).toBe('monthly')
  })

  it('takes method, rate, penalty, grace days and fees from the settings, and nothing about the one loan', () => {
    const form = loanFormFrom(settings)

    expect(form).toMatchObject({ method: 'diminishing', rate: '3.50', penalty: '5.00', grace: '3' })
    expect(form.fees.map(({ name, kind, value }) => [name, kind, value])).toEqual([['Document fee', 'fixed', '150.00']])
    expect([form.amount, form.down, form.term, form.release, form.first]).toEqual(['', '', '', '', ''])
  })

  it('reads the same until something is typed', () => {
    const form = loanFormFrom(settings)
    const before = loanTyped(form)

    expect(loanTyped(loanFormFrom(settings))).toBe(before)
    expect(loanTyped({ ...form, amount: '1' })).not.toBe(before)
    expect(loanTyped({ ...form, fees: [] })).not.toBe(before)
  })
})

describe('checkLoan', () => {
  it('sends whole centavos and basis points', () => {
    expect(checkLoan(filled()).request).toEqual({
      loanAmountCentavos: 2_533_300,
      downPaymentCentavos: 500_000,
      rateBp: 200,
      termMonths: 6,
      method: 'flat',
      scheduleType: 'monthly',
      dueDays: null,
      releaseDate: '2026-04-10',
      firstDueDate: '2026-05-10',
      penaltyBp: 500,
      graceDays: 3,
      fees: [],
    })
    expect(checkLoan(filled({ down: '' })).request?.downPaymentCentavos).toBe(0)
  })

  it('sends the two due days of a semi-monthly loan only', () => {
    const semi = filled({ schedule: 'semi_monthly', day1: '30', day2: '15', first: '2026-04-30' })

    expect(checkLoan(semi).request).toMatchObject({ scheduleType: 'semi_monthly', dueDays: [30, 15] })
    expect(checkLoan(filled({ day1: 'x', day2: '' })).request?.dueDays).toBeNull()
  })

  it('sends fees with the value of their kind', () => {
    const fees = [feeRow(' Processing ', 'percent', '2.5'), feeRow('Document', 'fixed', '1,500.05')]

    expect(checkLoan(filled({ fees })).request?.fees).toEqual([
      { name: 'Processing', kind: 'percent', percentBp: 250 },
      { name: 'Document', kind: 'fixed', amountCentavos: 150_005 },
    ])
  })

  it('reports every missing field at once', () => {
    const { errors, request } = checkLoan(loanFormFrom(null))

    expect(request).toBeNull()
    for (const field of ['amount', 'rate', 'term', 'method', 'release', 'first', 'penalty', 'grace'] as const) {
      expect(errors[field], field).toBeDefined()
    }
    expect(errors.down).toBeUndefined()
  })

  it.each([
    ['amount', { amount: '1,00' }],
    ['amount', { amount: '10000000.01', down: '' }],
    ['amount', { amount: '99.99', down: '' }],
    ['amount', { amount: '1000000.01', down: '' }],
    ['down', { down: '-1' }],
    ['down', { down: '25,333.00' }],
    ['rate', { rate: '20.01' }],
    ['term', { term: '0' }],
    ['term', { term: '61' }],
    ['term', { term: '1.5' }],
    ['first', { first: '2026-04-10' }],
    ['first', { first: '2026-06-10' }],
    ['penalty', { penalty: '25.01' }],
    ['grace', { grace: '31' }],
    ['day1', { schedule: 'semi_monthly', day1: '0', day2: '15' }],
    ['day2', { schedule: 'semi_monthly', day1: '15', day2: '15' }],
    ['day2', { schedule: 'semi_monthly', day1: '28', day2: '31' }],
  ] as [keyof LoanForm, Partial<LoanForm>][])('refuses %s in %o', (field, change) => {
    const { errors, request } = checkLoan(filled(change))

    expect(request).toBeNull()
    expect(errors[field as 'amount']).toBeDefined()
  })

  it.each([
    [{ amount: '100', down: '' }],
    [{ amount: '1,000,000.00', down: '' }],
    [{ amount: '10,000,000.00', down: '9,000,000.00' }],
    [{ rate: '0', penalty: '0', grace: '0' }],
    [{ first: '2026-04-11' }],
    [{ first: '2026-06-09' }],
    // Dates that need today's date are left to the Worker.
    [{ release: '1999-04-10', first: '1999-05-10' }],
  ] as Partial<LoanForm>[][])('takes %o', (change) => {
    expect(checkLoan(filled(change)).request).not.toBeNull()
  })

  it('refuses a fee without a name or a value', () => {
    const fees = [feeRow('', 'fixed', '')]
    const { errors, request } = checkLoan(filled({ fees }))

    expect(request).toBeNull()
    expect(errors.fees[fees[0]!.key]).toMatchObject({ name: expect.any(String), value: expect.any(String) })
  })
})

describe('loanFailure', () => {
  const failure = (code: ApiFailure['code'], message = 'From the server.'): ApiFailure => ({ ok: false, code, message })

  it.each([
    ['invalid_loan_amount', 'amount'],
    ['invalid_down_payment', 'down'],
    ['invalid_principal', 'amount'],
    ['invalid_rate', 'rate'],
    ['invalid_term', 'term'],
    ['invalid_method', 'method'],
    ['invalid_schedule_type', 'schedule'],
    ['invalid_due_days', 'day1'],
    ['invalid_date', 'release'],
    ['release_in_future', 'release'],
    ['release_too_old', 'release'],
    ['first_due_out_of_range', 'first'],
    ['first_due_not_due_day', 'first'],
    ['invalid_penalty', 'penalty'],
    ['invalid_grace_days', 'grace'],
    ['fees_too_high', 'list'],
    ['too_many_fees', 'list'],
    ['invalid_fee', 'list'],
  ] as const)('puts %s on %s', (code, field) => {
    const { errors, message } = loanFailure(failure(code), [])

    expect(errors[field]).toBeDefined()
    expect(message).toBe('')
  })

  it('puts a fee refusal on the row it names', () => {
    const rows = [feeRow('A', 'fixed', '1'), feeRow('a', 'fixed', '1')]
    const { errors } = loanFailure(failure('duplicate_fee_name', 'Fee 2: another fee already has this name.'), rows)

    expect(Object.keys(errors.fees)).toEqual([String(rows[1]!.key)])
  })

  it('says why a schedule cannot be saved above the form, and keeps other messages', () => {
    expect(loanFailure(failure('principal_part_not_positive'), []).message).toContain('no principal')
    expect(loanFailure(failure('negative_interest'), []).message).toContain('negative interest')
    expect(loanFailure(failure('internal_error'), []).message).toBe('From the server.')
    expect(loanFailure({ ok: false, message: 'No answer.' }, []).message).toBe('No answer.')
  })
})

describe('withoutStale', () => {
  const errors: LoanErrors = { amount: 'a', down: 'd', release: 'r', first: 'f', term: 't', list: 'l', fees: {} }

  const after = (change: Partial<LoanForm>, shown: LoanErrors = errors) => {
    const before = filled()
    return withoutStale(shown, before, { ...copyOfLoan(before), ...change })
  }

  it('keeps every error while nothing changes', () => {
    expect(after({})).toEqual(errors)
  })

  it('drops the error of the field that changed, and keeps the others', () => {
    expect(after({ term: '12' })).toEqual({ ...errors, term: undefined })
  })

  it('drops what compares another field with the changed one', () => {
    expect(after({ release: '2026-04-11' })).toEqual({ amount: 'a', down: 'd', term: 't', list: 'l', fees: {} })
    expect(after({ down: '1' })).toEqual({ release: 'r', first: 'f', term: 't', fees: {} })
  })

  it('drops a fee error when its row changes, and a name error of any row when a name does', () => {
    const rows = [feeRow('A', 'fixed', '1'), feeRow('a', 'fixed', '')]
    const before = filled({ fees: rows })
    const shown: LoanErrors = {
      list: 'l',
      fees: { [rows[0]!.key]: { value: 'v0' }, [rows[1]!.key]: { name: 'n1', value: 'v1' } },
    }
    const change = (row: number, part: 'name' | 'value') => {
      const now = copyOfLoan(before)
      now.fees[row]![part] += 'x'
      return withoutStale(shown, before, now)
    }

    expect(change(0, 'value')).toEqual({ fees: { [rows[1]!.key]: { name: 'n1', value: 'v1' } } })
    expect(change(0, 'name')).toEqual({ fees: { [rows[0]!.key]: { value: 'v0' }, [rows[1]!.key]: { value: 'v1' } } })
  })

  /** The errors the form itself shows for `before`, then what is left of them after a change. */
  const still = (before: LoanForm, change: Partial<LoanForm>) =>
    withoutStale(checkLoan(before).errors, before, { ...copyOfLoan(before), ...change })

  it('keeps the error of another field while it is still true', () => {
    const empty = filled({ release: '', first: '' })
    expect(still(empty, { release: '2026-04-11' }).first).toBe('Enter the first due date.')
    expect(still(filled({ amount: '' }), { down: '1' }).amount).toBe('Enter the loan amount.')
    expect(still(filled({ down: 'x' }), { amount: '2,000.00' }).down).toContain('two decimals')
    const days = filled({ schedule: 'semi_monthly', day1: '', day2: '' })
    expect(still(days, { day1: '5' }).day2).toContain('from 1 to 31')
  })

  it('drops the error of another field once the edit settles it', () => {
    const down = filled({ amount: '1,000.00', down: '2,000.00' })
    expect(still(down, { amount: '5,000.00' }).down).toBeUndefined()
    const days = filled({ schedule: 'semi_monthly', day1: '5', day2: '5' })
    expect(still(days, { day1: '6' }).day2).toBeUndefined()
  })

  it('keeps the fee errors of other rows when one row is named, added or removed', () => {
    const rows = [feeRow('', 'fixed', '1'), feeRow('', 'fixed', '')]
    const before = filled({ fees: rows })
    const second = checkLoan(before).errors.fees[rows[1]!.key]
    expect(second?.name).toBe('Enter a name for this fee.')

    const named = [{ ...rows[0]!, name: 'Processing' }, rows[1]!]
    expect(still(before, { fees: named }).fees).toEqual({ [rows[1]!.key]: second })
    expect(still(before, { fees: [...rows, feeRow('', 'fixed', '')] }).fees).toEqual(checkLoan(before).errors.fees)
    expect(still(before, { fees: [rows[1]!] }).fees).toEqual({ [rows[1]!.key]: second })
  })

  it('drops a duplicate name once the other row is removed', () => {
    const rows = [feeRow('A', 'fixed', '1'), feeRow('a', 'fixed', '1')]
    expect(still(filled({ fees: rows }), { fees: [rows[1]!] }).fees).toEqual({})
  })

  it('keeps what only the Worker checks while the edit cannot settle it', () => {
    const fees = [feeRow('A', 'fixed', '1')]
    const before = filled({ fees })
    const refused = (code: 'fees_too_high' | 'first_due_not_due_day') =>
      loanFailure({ ok: false, code, message: '' }, fees).errors
    const after = (code: 'fees_too_high' | 'first_due_not_due_day', change: Partial<LoanForm>) =>
      withoutStale(refused(code), before, { ...copyOfLoan(before), ...change })

    expect(after('fees_too_high', { fees: [...fees, feeRow('B', 'fixed', '1')] }).list).toBeDefined()
    expect(after('fees_too_high', { fees: [{ ...fees[0]!, name: 'B' }] }).list).toBeDefined()
    expect(after('fees_too_high', { fees: [] }).list).toBeUndefined()
    expect(after('fees_too_high', { fees: [{ ...fees[0]!, value: '2' }] }).list).toBeUndefined()
    expect(after('first_due_not_due_day', { release: '2026-04-11' }).first).toBeDefined()
    expect(after('first_due_not_due_day', { first: '2026-05-15' }).first).toBeUndefined()
  })
})

describe('what is shown', () => {
  it('shows basis points as a percent from their digits', () => {
    expect([0, 5, 200, 2050, 10_000].map(percent)).toEqual(['0.00%', '0.05%', '2.00%', '20.50%', '100.00%'])
  })

  it('takes the Manila day, eight hours ahead of UTC', () => {
    expect(manilaToday(Date.parse('2026-12-31T15:59:59Z'))).toBe('2026-12-31')
    expect(manilaToday(Date.parse('2026-12-31T16:00:00Z'))).toBe('2027-01-01')
  })

  it('warns about a past release date that can still be saved', () => {
    const warned = (release: string) => releaseWarning(release, '2026-12-30') === PAST_RELEASE

    expect(['2026-12-29', '2021-12-30'].map(warned)).toEqual([true, true])
    expect(['', '2026-12-30', '2026-12-31', '2021-12-29', '0202-01-01'].map(warned)).toEqual([false, false, false, false, false])
  })

  it('words a schedule', () => {
    expect(scheduleText('monthly', null, 1)).toBe('Monthly, 1 month')
    expect(scheduleText('semi_monthly', [30, 15], 6)).toBe('Semi-monthly on days 15 and 30, 6 months')
  })

  const list = (rows: number, total: number, page = 1) =>
    ({ asOf: '2026-12-30', loans: new Array(rows).fill(null), total, page, pageSize: 50 }) as LoanListResponse

  it('sums up the list for what was asked', () => {
    expect(loanListSummary(list(1, 1), { search: '', status: '' })).toBe('1 loan')
    expect(loanListSummary(list(3, 3), { search: 'ana', status: 'fully_paid' })).toBe('3 fully paid loans for “ana”')
    expect(loanListSummary(list(5, 55, 2), { search: '', status: 'active' })).toBe('Loans 51 to 55 of 55 active loans')
    expect(loanListSummary(list(0, 0), { search: '', status: 'cancelled' })).toBe('No cancelled loans.')
    expect(loanListSummary(list(0, 55, 3), { search: '', status: '' })).toBe('No loans on page 3. There are 55 loans.')
    expect(pageCount(list(5, 55))).toBe(2)
  })

  it('remembers the search of one lender only, until it is forgotten', () => {
    loanSearch('AAAA22').search = 'ana'
    expect(loanSearch('AAAA22').search).toBe('ana')
    expect(loanSearch('BBBB22').search).toBe('')

    loanSearch('BBBB22').status = 'active'
    forgetLoanSearch()
    expect(loanSearch('BBBB22')).toMatchObject({ search: '', status: '', page: 1 })
  })

  it('says what a reversal undid', () => {
    const payment = { id: 1, type: 'payment', date: '2027-01-06' } as LoanLedgerResponse['entries'][number]
    const reversal = { ...payment, id: 2, type: 'reversal', reversesEntryId: 1 } as typeof payment

    expect(reversalText(reversal, [payment, reversal])).toBe('Undoes the payment dated 6 Jan 2027')
  })

  it('says what is wrong with a cancel reason', () => {
    expect(reasonError('entered twice\nby mistake')).toBeUndefined()
    expect(reasonError('  \n ')).toBe('Enter a reason for cancelling.')
    expect(reasonError('a'.repeat(501))).toContain('500 characters')
    expect(reasonError('a'.repeat(500))).toBeUndefined()
    expect(reasonError('a\tb')).toContain('hidden characters')
  })
})

describe('loan calls', () => {
  function answer(status: number, body: unknown) {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }))
    vi.stubGlobal('fetch', fetch)
    return fetch
  }
  afterEach(() => vi.unstubAllGlobals())

  const terms = checkLoan(filled()).request!
  const row = { number: 1, dueDate: '2027-01-30', principalCentavos: 1, interestCentavos: 0, totalCentavos: 1, balanceCentavos: 0 }
  const preview: LoanPreviewResponse = {
    asOf: '2026-12-30',
    borrower: { id: 4, name: 'Ana' },
    preview: {
      principalCentavos: 1,
      fees: [{ name: 'Fee', kind: 'fixed', percentBp: null, amountCentavos: 1 }],
      feeTotalCentavos: 1,
      moneyReleasedCentavos: 0,
      instalmentCount: 1,
      totalInterestCentavos: 0,
      totalToPayCentavos: 1,
      dueDays: null,
      releaseIsPast: false,
      instalments: [row],
    },
  }
  const figures = { status: 'active' as const, totalOwedCentavos: 1, overdueCentavos: 0, nextDue: null }
  const listed = { id: 9, borrowerId: 4, borrowerName: 'Ana', releaseDate: '2026-12-01', principalCentavos: 1, figures }
  const ledger: LoanLedgerResponse = {
    asOf: '2026-12-30',
    loan: {
      id: 9,
      borrower: { id: 4, name: 'Ana' },
      loanAmountCentavos: 1,
      downPaymentCentavos: 0,
      principalCentavos: 1,
      feeTotalCentavos: 0,
      moneyReleasedCentavos: 1,
      totalInterestCentavos: 0,
      rateBp: 0,
      termMonths: 1,
      method: 'flat',
      scheduleType: 'semi_monthly',
      dueDays: [15, 30],
      releaseDate: '2026-12-01',
      firstDueDate: '2027-01-15',
      penaltyBp: 0,
      graceDays: 0,
      fees: [],
    },
    figures: {
      ...figures,
      unpaidPrincipalCentavos: 1,
      unpaidInterestCentavos: 0,
      unpaidPenaltyCentavos: 0,
      nextDue: { number: 1, dueDate: '2027-01-15', amountCentavos: 1 },
    },
    instalments: [
      {
        ...row,
        state: {
          penaltyCentavos: 0,
          unpaidPenaltyCentavos: 0,
          unpaidInterestCentavos: 0,
          unpaidPrincipalCentavos: 1,
          unpaidCentavos: 1,
          status: 'upcoming',
        },
      },
    ],
    entries: [
      {
        id: 2,
        type: 'payment',
        date: '2026-12-02',
        cashCentavos: 1,
        discountCentavos: 0,
        reason: null,
        reversesEntryId: null,
        reversed: false,
        allocation: { cash: [{ number: 1, penaltyCentavos: 0, interestCentavos: 0, principalCentavos: 1 }], discount: [] },
      },
    ],
    cancellation: null,
    canCancel: false,
  }
  /** Stored figures only: what the Worker gives for a loan it cannot calculate. */
  const uncalculated: LoanLedgerResponse = {
    ...ledger,
    figures: null,
    instalments: [{ ...row, state: null }],
    entries: [{ ...ledger.entries[0]!, allocation: null }],
  }

  it.each([
    ['previewLoan', () => previewLoan(4, terms), 'POST', '/api/borrowers/4/loans/preview', terms, preview],
    ['createLoan', () => createLoan(4, { ...terms, requestKey: 'key-12345' }), 'POST', '/api/borrowers/4/loans',
      { ...terms, requestKey: 'key-12345' }, { loanId: 9, alreadyCreated: false }],
    ['searchLoans', () => searchLoans({ search: 'ana', status: '', page: 1 }), 'POST', '/api/loans/search',
      { search: 'ana', status: '', page: 1 }, { asOf: '2026-12-30', loans: [listed], total: 1, page: 1, pageSize: 50 }],
    ['getLoan', () => getLoan(9), 'GET', '/api/loans/9', undefined, ledger],
    ['getLoan, uncalculable', () => getLoan(9), 'GET', '/api/loans/9', undefined, uncalculated],
    ['cancelLoan', () => cancelLoan(9, { reason: 'x', requestKey: 'key-12345' }), 'POST', '/api/loans/9/cancel',
      { reason: 'x', requestKey: 'key-12345' }, { ...ledger, cancellation: { date: '2026-12-30', reason: 'x' } }],
  ])('%s calls its route and takes the answer', async (_name, call, method, path, sent, body) => {
    const fetch = answer(200, body)

    expect(await call()).toEqual({ ok: true, data: body })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe(path)
    expect(init.method).toBe(method)
    expect(init.body && JSON.parse(init.body)).toEqual(sent)
  })

  it.each([
    ['a preview with a fraction of a centavo', () => previewLoan(4, terms),
      { ...preview, preview: { ...preview.preview, totalInterestCentavos: 0.5 } }],
    ['a preview without its schedule', () => previewLoan(4, terms),
      { ...preview, preview: { ...preview.preview, instalments: undefined } }],
    ['a create without a loan id', () => createLoan(4, { ...terms, requestKey: 'k' }), { alreadyCreated: false }],
    ['a list without its day', () => searchLoans({}), { loans: [], total: 0, page: 1, pageSize: 50 }],
    ['a list row without figures', () => searchLoans({}),
      { asOf: '2026-12-30', loans: [{ ...listed, figures: undefined }], total: 1, page: 1, pageSize: 50 }],
    ['a ledger without terms', () => getLoan(9), { ...ledger, loan: undefined }],
    ['a ledger with a negative amount', () => getLoan(9),
      { ...ledger, figures: { ...ledger.figures, totalOwedCentavos: -1 } }],
    ['a ledger with an unknown status', () => getLoan(9),
      { ...ledger, instalments: [{ ...row, state: { ...ledger.instalments[0]!.state, status: 'late' } }] }],
  ])('is an error for %s', async (_case, call, body) => {
    answer(200, body)

    expect(await call()).toEqual({ ok: false, message: UNEXPECTED })
  })

  it('passes on the loan that used a request key', async () => {
    answer(409, { error: { code: 'request_key_conflict', message: 'Used.', loanId: 12 } })

    expect(await createLoan(4, { ...terms, requestKey: 'k' })).toEqual({
      ok: false,
      code: 'request_key_conflict',
      message: 'Used.',
      loanId: 12,
    })
  })
})
