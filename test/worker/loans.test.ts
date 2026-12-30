// A lender's loans (docs/data-model.md, "Loans, as built"). Figures are typed from the worked examples of
// docs/loan-rules.md; the clock is the test's own.
import { applyD1Migrations, env, reset } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seedLoanStatements } from '../../scripts/seed-loans.mjs'
import type {
  CreateLoanResponse,
  LoanLedgerResponse,
  LoanListResponse,
  LoanPreviewResponse,
  LoanTermsRequest,
} from '../../src/shared/api'
import { createApp } from '../../src/worker/app'
import { sha256Hex } from '../../src/worker/credentials.mjs'
import { insertCancel, insertLoan, readLoan, type Ctx } from '../../src/worker/data'
import { accountRow, insert, key, makeEvent, makeLender, makeLoan, scalar, sql, type Lender } from './seed'

const origin = 'http://app.test'

/** A figure as the sheet writes it ('10,000.00') in centavos. */
const c = (figure: string) => Number(figure.replace(/[,.]/g, ''))
/** Midday in Manila on the given day. */
const noon = (date: string) => Date.parse(`${date}T12:00:00+08:00`) / 1000

let clock: number
let l1: Lender
let l2: Lender
/** Sessions of the two lenders. */
let one: string
let two: string
let logs: unknown[][]

const app = createApp({ now: () => clock })

interface Call {
  method?: string
  body?: unknown
  rawBody?: string
  cookie?: string
  origin?: string | null
  type?: string
}

function call(path: string, options: Call = {}) {
  const method = options.method ?? (options.body !== undefined || options.rawBody !== undefined ? 'POST' : 'GET')
  const headers: Record<string, string> = {}
  if (method !== 'GET' && options.origin !== null) headers.Origin = options.origin ?? origin
  if (options.cookie) headers.Cookie = options.cookie
  const body = options.body !== undefined ? JSON.stringify(options.body) : options.rawBody
  if (body !== undefined) headers['Content-Type'] = options.type ?? 'application/json'
  return app.request(`${origin}${path}`, { method, headers, body }, env)
}

/** E1. */
const E1: LoanTermsRequest = {
  loanAmountCentavos: c('10,000.00'),
  downPaymentCentavos: 0,
  rateBp: 500,
  termMonths: 6,
  method: 'flat',
  scheduleType: 'monthly',
  releaseDate: '2026-01-15',
  firstDueDate: '2026-02-15',
  penaltyBp: 500,
  graceDays: 3,
  fees: [],
}
const terms = (change: object = {}) => ({ ...E1, ...change })

const preview = (change: object = {}, cookie = one, borrower = l1.borrowerId) =>
  call(`/api/borrowers/${borrower}/loans/preview`, { body: terms(change), cookie })
const create = (change: object = {}, cookie = one, borrower = l1.borrowerId) =>
  call(`/api/borrowers/${borrower}/loans`, { body: { ...terms(change), requestKey: 'loan-form-1', ...change }, cookie })
const cancel = (id: number, body: object = {}, cookie = one) =>
  call(`/api/loans/${id}/cancel`, { body: { reason: 'entered twice', requestKey: 'cancel-form-1', ...body }, cookie })

async function ok<T>(res: Response | Promise<Response>) {
  const answered = await res
  const body = await answered.json()
  expect([answered.status, body]).toEqual([200, expect.anything()])
  return body as T
}
async function refusal(res: Response | Promise<Response>) {
  const answered = await res
  return [answered.status, ((await answered.json()) as { error?: { code: string } }).error?.code]
}
const errorOf = async (res: Response | Promise<Response>) =>
  ((await (await res).json()) as { error: { code: string; message: string; loanId?: number } }).error

const made = async (change: object = {}) => (await ok<CreateLoanResponse>(create(change))).loanId
const ledger = (id: number, cookie = one) => ok<LoanLedgerResponse>(call(`/api/loans/${id}`, { cookie }))
const list = (body: object = {}, cookie = one) => ok<LoanListResponse>(call('/api/loans/search', { body, cookie }))

async function sessionFor(accountId: number) {
  const token = `${accountId}-${key()}`.padEnd(43, 'x')
  await insert('sessions', {
    account_id: accountId,
    token_hash: await sha256Hex(token),
    created_at: 0,
    expires_at: 4_000_000_000,
  }).run()
  return `__Host-session=${token}`
}

const ready = (accountId: number) =>
  sql(
    'UPDATE accounts SET password_hash = ?, must_change_password = 0, temp_expires_at = NULL WHERE id = ?',
    'c'.repeat(64),
    accountId,
  ).run()

const rows = async (query: string) => (await sql(query).all<Record<string, unknown>>()).results
const TABLES = ['loans', 'loan_fees', 'instalments', 'loan_seals', 'loan_events', 'audit_log']
const everything = async () => JSON.stringify(await Promise.all(TABLES.map((t) => rows(`SELECT * FROM ${t}`))))
const count = (table: string) => scalar(`SELECT count(*) FROM ${table}`)

beforeEach(async () => {
  await reset()
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
  clock = noon('2026-03-25')
  logs = []
  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logs.push(args))
  }
  l1 = await makeLender('TAMA23')
  l2 = await makeLender('BUKAS4')
  await ready(l1.accountId)
  await ready(l2.accountId)
  one = await sessionFor(l1.accountId)
  two = await sessionFor(l2.accountId)
})
afterEach(() => vi.restoreAllMocks())

// [due date, principal, interest]
type Row = [string, string, string]
const monthly = (days: string[], principal: string, interest: string, last: [string, string]): Row[] =>
  days.map((day, i) => [day, i < 5 ? principal : last[0], i < 5 ? interest : last[1]])
const MID = ['2026-02-15', '2026-03-15', '2026-04-15', '2026-05-15', '2026-06-15', '2026-07-15']

const SHEET: [string, Partial<LoanTermsRequest>, Row[]][] = [
  ['E1', {}, monthly(MID, '1,666.67', '500.00', ['1,666.65', '500.00'])],
  [
    'E2',
    { method: 'diminishing' },
    [
      ['2026-02-15', '1,470.17', '500.00'],
      ['2026-03-15', '1,543.68', '426.49'],
      ['2026-04-15', '1,620.86', '349.31'],
      ['2026-05-15', '1,701.91', '268.26'],
      ['2026-06-15', '1,787.00', '183.17'],
      ['2026-07-15', '1,876.38', '93.82'],
    ],
  ],
  [
    'E3',
    {
      loanAmountCentavos: c('12,345.67'),
      rateBp: 300,
      termMonths: 3,
      scheduleType: 'semi_monthly',
      dueDays: [30, 15],
      releaseDate: '2026-01-20',
      firstDueDate: '2026-01-30',
    },
    monthly(['2026-01-30', '2026-02-15', '2026-02-28', '2026-03-15', '2026-03-30', '2026-04-15'], '2,057.61', '185.19', [
      '2,057.62',
      '185.16',
    ]),
  ],
  [
    'E4',
    {
      loanAmountCentavos: c('20,000.00'),
      rateBp: 125,
      termMonths: 3,
      method: 'diminishing',
      scheduleType: 'semi_monthly',
      dueDays: [5, 20],
      releaseDate: '2026-03-01',
      firstDueDate: '2026-03-20',
    },
    [
      ['2026-03-20', '3,281.63', '125.00'],
      ['2026-04-05', '3,302.14', '104.49'],
      ['2026-04-20', '3,322.78', '83.85'],
      ['2026-05-05', '3,343.55', '63.08'],
      ['2026-05-20', '3,364.44', '42.19'],
      ['2026-06-05', '3,385.46', '21.16'],
    ],
  ],
  [
    'E5',
    {
      loanAmountCentavos: c('25,333.00'),
      downPaymentCentavos: c('5,000.00'),
      rateBp: 200,
      releaseDate: '2026-03-10',
      firstDueDate: '2026-04-10',
      fees: [
        { name: 'Processing fee', kind: 'percent', percentBp: 250 },
        { name: 'Document fee', kind: 'fixed', amountCentavos: c('150.00') },
      ],
    },
    monthly(['2026-04-10', '2026-05-10', '2026-06-10', '2026-07-10', '2026-08-10', '2026-09-10'], '3,388.83', '406.66', [
      '3,388.85',
      '406.66',
    ]),
  ],
  [
    'E10',
    {
      loanAmountCentavos: c('1,000.70'),
      rateBp: 100,
      releaseDate: '2026-01-10',
      firstDueDate: '2026-01-31',
    },
    monthly(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30'], '166.78', '10.01', [
      '166.80',
      '9.99',
    ]),
  ],
]

const amounts = (schedule: LoanPreviewResponse['preview']['instalments']): Row[] =>
  schedule.map((row) => [row.dueDate, money(row.principalCentavos), money(row.interestCentavos)])
const money = (centavos: number) =>
  `${Math.floor(centavos / 100).toLocaleString('en-US')}.${String(centavos % 100).padStart(2, '0')}`

describe('preview and create', () => {
  it.each(SHEET)('%s: the preview, the saved rows and the ledger are the sheet', async (_, change, sheet) => {
    const before = await everything()
    const { preview: shown } = await ok<LoanPreviewResponse>(preview(change))
    expect(amounts(shown.instalments)).toEqual(sheet)
    expect(await everything()).toBe(before)

    const id = await made(change)
    const saved = await rows('SELECT * FROM instalments ORDER BY number')
    expect(saved.map((r) => [r.due_date, money(r.principal_centavos as number), money(r.interest_centavos as number)])).toEqual(
      sheet,
    )
    const view = await ledger(id)
    expect(view.instalments.map(({ state, ...row }) => row)).toEqual(shown.instalments)
    expect(view.loan).toMatchObject({
      principalCentavos: shown.principalCentavos,
      feeTotalCentavos: shown.feeTotalCentavos,
      moneyReleasedCentavos: shown.moneyReleasedCentavos,
      totalInterestCentavos: shown.totalInterestCentavos,
      dueDays: shown.dueDays,
      fees: shown.fees,
    })
  })

  it('shows E5 fees and money released, and stores them', async () => {
    const change = SHEET[4]![1]
    const { preview: shown, borrower, asOf } = await ok<LoanPreviewResponse>(preview(change))
    expect(asOf).toBe('2026-03-25')
    expect(borrower).toEqual({ id: l1.borrowerId, name: 'Borrower' })
    expect(shown).toMatchObject({
      principalCentavos: c('20,333.00'),
      feeTotalCentavos: c('658.33'),
      moneyReleasedCentavos: c('19,674.67'),
      totalToPayCentavos: c('22,772.96'),
      releaseIsPast: true,
      dueDays: null,
    })
    expect(shown.fees).toEqual([
      { name: 'Processing fee', kind: 'percent', percentBp: 250, amountCentavos: c('508.33') },
      { name: 'Document fee', kind: 'fixed', percentBp: null, amountCentavos: c('150.00') },
    ])
    await made(change)
    expect(await rows('SELECT position, name, kind, percent_bp, amount_centavos FROM loan_fees ORDER BY position')).toEqual([
      { position: 1, name: 'Processing fee', kind: 'percent', percent_bp: 250, amount_centavos: c('508.33') },
      { position: 2, name: 'Document fee', kind: 'fixed', percent_bp: null, amount_centavos: c('150.00') },
    ])
    expect(await rows('SELECT down_payment_centavos, money_released_centavos, created_by, lender_id FROM loans')).toEqual([
      {
        down_payment_centavos: c('5,000.00'),
        money_released_centavos: c('19,674.67'),
        created_by: l1.accountId,
        lender_id: l1.id,
      },
    ])
  })

  it('takes nothing computed from the request', async () => {
    const id = await made({
      principalCentavos: 1,
      instalments: [{ number: 1, principalCentavos: 1 }],
      feeTotalCentavos: 9,
      moneyReleasedCentavos: 9,
      lenderId: l2.id,
      borrowerId: l2.borrowerId,
      createdBy: l2.accountId,
      id: 999,
      fees: [{ name: 'Stamp', kind: 'fixed', amountCentavos: 100, amount: 5 }],
    })
    expect(await rows('SELECT id, lender_id, borrower_id, principal_centavos, fee_total_centavos FROM loans')).toEqual([
      { id, lender_id: l1.id, borrower_id: l1.borrowerId, principal_centavos: c('10,000.00'), fee_total_centavos: 100 },
    ])
    expect(await count('instalments')).toBe(6)
  })

  it('saves the largest loan with 120 instalments and ten long fee names', async () => {
    const fees = Array.from({ length: 10 }, (_, i) => ({
      name: `${i}${'\u{1F600}'.repeat(59)}`,
      kind: 'percent' as const,
      percentBp: 999,
    }))
    const id = await made({
      loanAmountCentavos: c('10,000,000.00'),
      downPaymentCentavos: c('9,000,000.00'),
      rateBp: 2000,
      termMonths: 60,
      scheduleType: 'semi_monthly',
      dueDays: [15, 31],
      releaseDate: '2026-02-01',
      firstDueDate: '2026-02-15',
      fees,
    })
    const view = await ledger(id)
    expect(view.instalments).toHaveLength(120)
    expect(view.loan.fees).toHaveLength(10)
    expect(view.instalments.at(-1)!.balanceCentavos).toBe(0)
  })

  it('writes one audit row with the terms and fees and nothing about the borrower', async () => {
    const id = await made({ fees: [{ name: 'Stamp', kind: 'fixed', amountCentavos: 100 }] })
    const [row] = await rows('SELECT * FROM audit_log')
    expect(row).toMatchObject({
      at: clock,
      actor_account_id: l1.accountId,
      action: 'loan.create',
      lender_id: l1.id,
      record_type: 'loan',
      record_id: id,
      old_values: null,
    })
    expect(JSON.parse(row!.new_values as string)).toEqual({
      loanAmountCentavos: 1000000,
      downPaymentCentavos: 0,
      principalCentavos: 1000000,
      feeTotalCentavos: 100,
      moneyReleasedCentavos: 999900,
      rateBp: 500,
      termMonths: 6,
      method: 'flat',
      scheduleType: 'monthly',
      dueDays: null,
      releaseDate: '2026-01-15',
      firstDueDate: '2026-02-15',
      penaltyBp: 500,
      graceDays: 3,
      instalmentCount: 6,
      fees: [{ name: 'Stamp', kind: 'fixed', percentBp: null, amountCentavos: 100 }],
    })
    expect(row!.new_values).not.toMatch(/Borrower|0900|example\.com/)
    expect(await count('audit_log')).toBe(1)
  })

  it('is not changed by a later save of the settings', async () => {
    const id = await made()
    const before = await ledger(id)
    await ok(call('/api/settings', { cookie: one, body: { method: 'diminishing', rateBp: 1, penaltyBp: 1, graceDays: 1, fees: [] } }))
    expect(await ledger(id)).toEqual(before)
  })
})

describe('refusals, the same on preview and create', () => {
  const fee = (change: object) => ({ name: 'Stamp', kind: 'fixed', amountCentavos: 100, ...change })
  const semi = { scheduleType: 'semi_monthly', dueDays: [15, 31], releaseDate: '2026-02-01', firstDueDate: '2026-02-15' }

  it.each<[string, object]>([
    ['invalid_loan_amount', { loanAmountCentavos: 0 }],
    ['invalid_loan_amount', { loanAmountCentavos: 1_000_000_001 }],
    ['invalid_loan_amount', { loanAmountCentavos: 1000000.5 }],
    ['invalid_loan_amount', { loanAmountCentavos: 1e300 }],
    ['invalid_down_payment', { downPaymentCentavos: -1 }],
    ['invalid_down_payment', { downPaymentCentavos: c('10,000.00') }],
    ['invalid_principal', { loanAmountCentavos: c('99.99') }],
    ['invalid_principal', { loanAmountCentavos: c('1,000,000.01') }],
    ['invalid_rate', { rateBp: -1 }],
    ['invalid_rate', { rateBp: 2001 }],
    ['invalid_term', { termMonths: 0 }],
    ['invalid_term', { termMonths: 61 }],
    ['invalid_term', { termMonths: 1.5 }],
    ['invalid_method', { method: 'Flat' }],
    ['invalid_schedule_type', { scheduleType: 'weekly' }],
    ['invalid_penalty', { penaltyBp: 2501 }],
    ['invalid_grace_days', { graceDays: 31 }],
    ['too_many_fees', { fees: Array.from({ length: 11 }, (_, i) => fee({ name: `F${i}` })) }],
    ['invalid_fee_name', { fees: [fee({ name: '\u2800 \u200b' })] }],
    ['invalid_fee_name', { fees: [fee({ name: 'x'.repeat(61) })] }],
    ['invalid_fee_name', { fees: [fee({ name: 'a\u202eb' })] }],
    ['duplicate_fee_name', { fees: [fee({ name: 'Doc  fee' }), fee({ name: 'DOC\u200b FEE' })] }],
    ['duplicate_fee_name', { fees: [fee({ name: '\u00e9' }), fee({ name: 'e\u0301' })] }],
    ['invalid_fee_amount', { fees: [fee({ amountCentavos: 0 })] }],
    ['invalid_fee_amount', { fees: [fee({ amountCentavos: 100_000_000 })] }],
    ['invalid_fee_percent', { fees: [{ name: 'P', kind: 'percent', percentBp: 10_001 }] }],
    ['fees_too_high', { fees: [fee({ amountCentavos: c('10,000.00') })] }],
    ['fees_too_high', { fees: [{ name: 'P', kind: 'percent', percentBp: 10_000 }] }],
    ['invalid_date', { releaseDate: '2026-02-30' }],
    ['invalid_date', { firstDueDate: '15/02/2026' }],
    ['release_in_future', { releaseDate: '2026-03-26', firstDueDate: '2026-04-15' }],
    ['release_too_old', { releaseDate: '2021-03-24', firstDueDate: '2021-04-15' }],
    ['first_due_out_of_range', { firstDueDate: '2026-01-15' }],
    ['first_due_out_of_range', { firstDueDate: '2026-03-17' }],
    ['invalid_due_days', { dueDays: [1, 15] }],
    ['invalid_due_days', { ...semi, dueDays: [28, 30] }],
    ['invalid_due_days', { ...semi, dueDays: [15, 15] }],
    ['invalid_due_days', { ...semi, dueDays: [15] }],
    ['invalid_due_days', { ...semi, dueDays: null }],
    ['first_due_not_due_day', { ...semi, dueDays: [5, 20] }],
    ['negative_interest', { loanAmountCentavos: c('100.00'), rateBp: 1, termMonths: 60, ...semi }],
    ['principal_part_not_positive', { loanAmountCentavos: c('100.00'), rateBp: 2000, termMonths: 60, method: 'diminishing', ...semi }],
  ])('%s: %j', async (code, change) => {
    const before = await everything()
    const shown = await preview(change)
    const saved = await create(change)
    expect([shown.status, saved.status]).toEqual([400, 400])
    const said = await errorOf(shown)
    expect(said.code).toBe(code)
    if (code === 'invalid_loan_amount') {
      expect(said.message).toBe('Enter a loan amount above 0, at most PHP 10,000,000.00, with at most two decimals.')
    }
    expect(await errorOf(saved)).toEqual(said)
    expect(await everything()).toBe(before)
  })

  it.each<[string, object]>([
    ['the oldest release date', { releaseDate: '2021-03-25', firstDueDate: '2021-04-15' }],
    ['today', { releaseDate: '2026-03-25', firstDueDate: '2026-03-26' }],
    ['a first due date 60 days on', { firstDueDate: '2026-03-16' }],
    ['the smallest loan', { loanAmountCentavos: c('100.00'), rateBp: 0, termMonths: 1 }],
    ['the longest fee name', { fees: [fee({ name: '\u{1F600}'.repeat(60) })] }],
  ])('accepts %s', async (_, change) => {
    await ok(preview(change))
    await ok(create(change))
  })

  it('takes the Manila day, and clamps 5 years before 29 February', async () => {
    const tomorrow = { releaseDate: '2026-03-26', firstDueDate: '2026-04-15' }
    clock = Date.parse('2026-03-25T15:59:59Z') / 1000
    expect(await refusal(preview(tomorrow))).toEqual([400, 'release_in_future'])
    clock += 1
    await ok(preview(tomorrow))
    clock = noon('2028-02-29')
    one = await sessionFor(l1.accountId)
    await ok(preview({ releaseDate: '2023-02-28', firstDueDate: '2023-03-15' }))
    expect(await refusal(preview({ releaseDate: '2023-02-27', firstDueDate: '2023-03-15' }))).toEqual([
      400,
      'release_too_old',
    ])
  })

  it.each<[string, unknown]>([
    ['nothing', {}],
    ['a string for a number', terms({ rateBp: '500' })],
    ['a null number', terms({ termMonths: null })],
    ['a number for a date', terms({ releaseDate: 20260115 })],
    ['fees not a list', terms({ fees: {} })],
    ['a null fee', terms({ fees: [null] })],
    ['a fee without a kind', terms({ fees: [{ name: 'A' }] })],
    ['a fee with both values', terms({ fees: [fee({ percentBp: 1 })] })],
    ['due days not a list', terms({ dueDays: '1,15' })],
    ['due days as strings', terms({ dueDays: ['1', '15'] })],
    ['a list', [terms()]],
  ])('refuses %s as not readable', async (_, body) => {
    for (const path of ['loans/preview', 'loans']) {
      const sent = Array.isArray(body) ? body : { ...(body as object), requestKey: 'loan-form-1' }
      expect(await refusal(call(`/api/borrowers/${l1.borrowerId}/${path}`, { body: sent, cookie: one }))).toEqual([
        400,
        'invalid_request',
      ])
    }
    expect(await count('loans')).toBe(0)
  })

  it('refuses a bad request key, content type, origin, method and an oversized body', async () => {
    for (const requestKey of [undefined, 1, 'short', 'x'.repeat(65), 'with space']) {
      expect(await refusal(create({ requestKey }))).toEqual([400, 'invalid_request'])
    }
    const path = `/api/borrowers/${l1.borrowerId}/loans`
    const rawBody = JSON.stringify({ ...terms(), requestKey: 'loan-form-1' })
    expect(await refusal(call(path, { rawBody, cookie: one, type: 'text/plain' }))).toEqual([400, 'invalid_request'])
    expect(await refusal(call(path, { rawBody: '{', cookie: one }))).toEqual([400, 'invalid_request'])
    for (const from of [null, 'http://evil.test']) {
      for (const url of [path, `${path}/preview`, '/api/loans/search', '/api/loans/1/cancel']) {
        expect(await refusal(call(url, { rawBody, cookie: one, origin: from }))).toEqual([403, 'forbidden_origin'])
      }
    }
    expect(await refusal(create({ extra: 'x'.repeat(9000) }))).toEqual([413, 'payload_too_large'])
    for (const url of [path, `${path}/preview`, '/api/loans/search', '/api/loans/1/cancel']) {
      expect((await call(url, { cookie: one })).status).toBe(405)
    }
    expect(await count('loans')).toBe(0)
  })
})

describe('whose it is', () => {
  it("answers another lender's borrower or loan like a missing one, whatever the body", async () => {
    const id = await made()
    const before = await everything()
    for (const [borrower, loan, cookie] of [
      [l1.borrowerId, id, two],
      [9999, 9999, one],
    ] as const) {
      for (const rawBody of [JSON.stringify({ ...terms(), requestKey: 'loan-form-1' }), '{', '{}']) {
        for (const url of [`/api/borrowers/${borrower}/loans`, `/api/borrowers/${borrower}/loans/preview`]) {
          expect(await refusal(call(url, { rawBody, cookie }))).toEqual([404, 'not_found'])
        }
        expect(await refusal(call(`/api/loans/${loan}/cancel`, { rawBody, cookie }))).toEqual([404, 'not_found'])
      }
      expect(await refusal(call(`/api/loans/${loan}`, { cookie }))).toEqual([404, 'not_found'])
    }
    expect((await list({}, two)).loans).toEqual([])
    expect((await list({ search: 'Borrower' }, two)).total).toBe(0)
    expect(await everything()).toBe(before)
  })

  it('refuses the other roles and a suspended lender', async () => {
    const id = await made()
    await ready(l1.borrowerAccountId)
    const borrower = await sessionFor(l1.borrowerAccountId)
    await insert('accounts', accountRow('admin', 'admin@example.com', null)).run()
    const admin = await sessionFor(await scalar("SELECT id FROM accounts WHERE role = 'admin'"))
    const before = await everything()
    const all = (cookie?: string) => [
      preview({}, cookie ?? ''),
      create({}, cookie ?? ''),
      call('/api/loans/search', { body: {}, cookie }),
      call(`/api/loans/${id}`, { cookie }),
      cancel(id, {}, cookie ?? ''),
    ]
    for (const [cookie, status] of [
      ['', 401],
      [borrower, 403],
      [admin, 403],
    ] as const) {
      expect(await Promise.all(all(cookie).map(async (res) => (await res).status))).toEqual(Array(5).fill(status))
    }
    await sql("UPDATE lenders SET status = 'suspended' WHERE id = ?", l1.id).run()
    expect(await Promise.all(all(one).map(async (res) => (await res).status))).toEqual(Array(5).fill(401))
    expect(await everything()).toBe(before)
  })
})

/** Runs `between` just before the first batch with an INSERT of this text, after the route's checks. */
function beforeWrite(text: string, between: () => Promise<unknown>) {
  const prepare = env.DB.prepare.bind(env.DB)
  const batch = env.DB.batch.bind(env.DB)
  let writing = false
  vi.spyOn(env.DB, 'prepare').mockImplementation((query: string) => {
    if (query.includes(text)) writing = true
    return prepare(query)
  })
  vi.spyOn(env.DB, 'batch').mockImplementation(async (statements) => {
    if (writing) {
      writing = false
      vi.restoreAllMocks()
      await between()
    }
    return batch(statements)
  })
}

const endings: [string, () => Promise<unknown>][] = [
  ['the lender is suspended', () => sql("UPDATE lenders SET status = 'suspended' WHERE id = ?", l1.id).run()],
  ['the session ends', () => sql('DELETE FROM sessions WHERE account_id = ?', l1.accountId).run()],
]

describe('writes are whole or nothing', () => {
  it.each(endings)('create writes nothing when %s on the way', async (_, between) => {
    const before = await everything()
    beforeWrite('INSERT INTO loans', between)
    expect(await refusal(create())).toEqual([401, 'unauthorized'])
    expect(await everything()).toBe(before)
  })

  it.each(endings)('cancel writes nothing when %s on the way', async (_, between) => {
    const id = await made()
    const before = await everything()
    beforeWrite('INSERT INTO loan_events', between)
    expect(await refusal(cancel(id))).toEqual([401, 'unauthorized'])
    expect(await everything()).toBe(before)
  })

  it.each(['loan_fees', 'instalments', 'loan_seals', 'audit_log'])('a failure at %s leaves nothing', async (table) => {
    await sql(`CREATE TRIGGER fail_here BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'no'); END`).run()
    const before = await everything()
    expect(await refusal(create({ fees: [{ name: 'A', kind: 'fixed', amountCentavos: 1 }] }))).toEqual([
      500,
      'internal_error',
    ])
    expect(await everything()).toBe(before)
  })

  it('a failed audit row leaves no cancel entry', async () => {
    const id = await made()
    await sql(`CREATE TRIGGER fail_here BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'no'); END`).run()
    expect(await refusal(cancel(id))).toEqual([500, 'internal_error'])
    expect(await count('loan_events')).toBe(0)
  })

  it('the data functions write nothing without a live session of that account', async () => {
    const ctx: Ctx = { accountId: l1.accountId, role: 'lender', lenderId: l1.id, borrowerId: null, mustChangePassword: false }
    const id = await makeLoan(l1)
    const session = { tokenHash: 'f'.repeat(64), now: clock }
    const before = await everything()
    const record = (await readLoan(env.DB, ctx, id))!
    expect(
      await insertLoan(
        env.DB,
        ctx,
        {
          borrowerId: l1.borrowerId,
          requestKey: 'no-session-key',
          terms: record.loan,
          dueDays: null,
          fees: [],
          instalments: record.state.instalments,
        },
        session,
      ),
    ).toBe(false)
    const entry = { loanId: id, seq: 1, date: '2026-03-25', reason: 'x', requestKey: 'no-session-key' }
    expect(await insertCancel(env.DB, ctx, entry, session)).toBe(false)
    expect(await everything()).toBe(before)
  })
})

describe('double submission', () => {
  it('saves one loan and one audit row, one after the other and at once', async () => {
    const id = await made()
    expect(await ok(create())).toEqual({ loanId: id, alreadyCreated: true })
    const [a, b] = await Promise.all([
      ok<CreateLoanResponse>(create({ requestKey: 'loan-form-2' })),
      ok<CreateLoanResponse>(create({ requestKey: 'loan-form-2' })),
    ])
    expect(a.loanId).toBe(b.loanId)
    expect([a.alreadyCreated, b.alreadyCreated].sort()).toEqual([false, true])
    expect([await count('loans'), await count('audit_log'), await count('instalments')]).toEqual([2, 2, 12])
  })

  it('answers the loan of a repeat even when its release date has since grown too old', async () => {
    const id = await made()
    clock = noon('2031-06-01')
    one = await sessionFor(l1.accountId)
    expect(await ok(create())).toEqual({ loanId: id, alreadyCreated: true })
  })

  it('names the loan when the same key comes with other terms or another borrower', async () => {
    const semi = { scheduleType: 'semi_monthly', dueDays: [15, 31], releaseDate: '2026-02-01', firstDueDate: '2026-02-15' }
    const fees = [{ name: 'A', kind: 'percent', percentBp: 100 }]
    const id = await made({ ...semi, fees })
    expect(await ok(create({ ...semi, fees, dueDays: [31, 15] }))).toEqual({ loanId: id, alreadyCreated: true })
    await insert('borrowers', { lender_id: l1.id, name: 'Second', mobile: '0900', request_key: key() }).run()
    const second = await scalar('SELECT max(id) FROM borrowers')
    await insert('accounts', accountRow('borrower', 'second@example.com', l1.id, second)).run()
    const before = await everything()
    for (const res of [
      create({ ...semi, fees, rateBp: 400 }),
      create({ ...semi, fees: [] }),
      create({ ...semi, fees: [{ name: 'a', kind: 'percent', percentBp: 100 }] }),
      create({ ...semi, fees, releaseDate: '2026-02-02' }),
      create({ ...semi, fees }, one, second),
    ]) {
      const answered = await res
      expect(answered.status).toBe(409)
      const error = await errorOf(answered)
      expect([error.code, error.loanId]).toEqual(['request_key_conflict', id])
      expect(error.message).toContain(`loan #${id}`)
    }
    expect(await everything()).toBe(before)
  })

  it('keeps each lender to its own keys', async () => {
    await made()
    const other = await ok<CreateLoanResponse>(create({}, two, l2.borrowerId))
    expect(other.alreadyCreated).toBe(false)
  })
})

describe('cancel', () => {
  it('records one entry dated today and an audit row without the reason, and the loan owes nothing', async () => {
    const id = await made()
    const view = await ok<LoanLedgerResponse>(cancel(id, { reason: '  wrong amount\r\nsee new loan ', date: '2020-01-01' }))
    expect(view.figures).toEqual({
      status: 'cancelled',
      totalOwedCentavos: 0,
      overdueCentavos: 0,
      unpaidPrincipalCentavos: 0,
      unpaidInterestCentavos: 0,
      unpaidPenaltyCentavos: 0,
      nextDue: null,
    })
    expect(view.cancellation).toEqual({ date: '2026-03-25', reason: 'wrong amount\nsee new loan' })
    expect(view.canCancel).toBe(false)
    expect(view.instalments.map((row) => row.state!.status)).toEqual(Array(6).fill(null))
    expect(await rows('SELECT seq, type, event_date, request_key FROM loan_events')).toEqual([
      { seq: 1, type: 'cancel', event_date: '2026-03-25', request_key: 'cancel-form-1' },
    ])
    const audit = await rows("SELECT * FROM audit_log WHERE action = 'loan.cancel'")
    expect(audit).toMatchObject([
      { actor_account_id: l1.accountId, lender_id: l1.id, record_type: 'loan', record_id: id, old_values: null },
    ])
    expect(audit[0]!.new_values).toBe('{"date":"2026-03-25"}')

    const [item] = (await list()).loans
    expect(item!.figures).toEqual({ status: 'cancelled', totalOwedCentavos: 0, overdueCentavos: 0, nextDue: null })
    const borrower = await ok<{ totalOwedCentavos: number }>(call(`/api/borrowers/${l1.borrowerId}`, { cookie: one }))
    expect(borrower.totalOwedCentavos).toBe(0)
  })

  it.each<[string, unknown]>([
    ['blank', '   '],
    ['invisible', '\u200b\u2800\u3164'],
    ['501 characters', 'x'.repeat(501)],
    ['a tab', 'a\tb'],
    ['a NUL', 'a\u0000b'],
    ['bidi', 'a\u202eb'],
    ['half a character', 'a\ud800'],
  ])('refuses a reason that is %s', async (_, reason) => {
    const id = await made()
    expect(await refusal(cancel(id, { reason }))).toEqual([400, 'invalid_reason'])
    expect(await count('loan_events')).toBe(0)
  })

  it('accepts 500 code points', async () => {
    await ok(cancel(await made(), { reason: '\u{1F600}'.repeat(500) }))
  })

  it('refuses a missing reason or key', async () => {
    const id = await made()
    for (const body of [{ reason: undefined }, { reason: 1 }, { requestKey: undefined }, { requestKey: 'short' }]) {
      expect(await refusal(cancel(id, body))).toEqual([400, 'invalid_request'])
    }
  })

  it('is idempotent by its key, final, and a key belongs to one loan', async () => {
    const first = await made()
    const second = await made({ requestKey: 'loan-form-2' })
    const [a, b] = await Promise.all([cancel(first), cancel(first)])
    expect([a.status, b.status]).toEqual([200, 200])
    await ok(cancel(first, { reason: 'another text' }))
    expect(await refusal(cancel(first, { requestKey: 'cancel-form-2' }))).toEqual([409, 'loan_cancelled'])
    const conflict = await cancel(second)
    expect(conflict.status).toBe(409)
    expect(await errorOf(conflict)).toMatchObject({ code: 'request_key_conflict', loanId: first })
    expect(await count('loan_events')).toBe(1)
    expect(await scalar("SELECT count(*) FROM audit_log WHERE action = 'loan.cancel'")).toBe(1)
  })

  it.each(['payment', 'payoff'] as const)('is refused with an active %s', async (type) => {
    const id = await made()
    await makeEvent(l1, id, { type, cash: c('13,000.00'), date: '2026-02-01' })
    const before = await everything()
    expect((await ledger(id)).canCancel).toBe(false)
    expect(await refusal(cancel(id))).toEqual([409, 'loan_has_payments'])
    expect(await everything()).toBe(before)
  })

  it('is allowed once every payment is reversed, and takes the next number', async () => {
    const id = await made()
    const payment = await makeEvent(l1, id, { cash: 100, date: '2026-02-01' })
    await makeEvent(l1, id, { type: 'reversal', target: payment, reason: 'wrong', date: '2026-02-02' })
    expect((await ledger(id)).canCancel).toBe(true)
    await ok(cancel(id))
    expect(await rows('SELECT seq, type FROM loan_events ORDER BY seq')).toEqual([
      { seq: 1, type: 'payment' },
      { seq: 2, type: 'reversal' },
      { seq: 3, type: 'cancel' },
    ])
  })

  it('reads again when a payment lands between the read and the write', async () => {
    const id = await made()
    beforeWrite('INSERT INTO loan_events', () => makeEvent(l1, id, { cash: 100, date: '2026-02-01' }))
    expect(await refusal(cancel(id))).toEqual([409, 'loan_has_payments'])
    expect(await count('loan_events')).toBe(1)
  })

  it('does not compute seq inside the insert', async () => {
    const id = await made()
    const prepare = vi.spyOn(env.DB, 'prepare')
    await ok(cancel(id))
    const inserts = prepare.mock.calls.map(([query]) => query).filter((q) => q.includes('INSERT INTO loan_events'))
    expect(inserts).toHaveLength(1)
    expect(inserts[0]).not.toMatch(/max\(|FROM loan_events/i)
  })
})

/** Seeds the typed rows of the sheet's E1 loan, penalty 5% and grace 3 days, with these entries. */
const payment = (loan: number, date: string, amount: string) => makeEvent(l1, loan, { date, cash: c(amount) })
const unpaid = (view: LoanLedgerResponse) =>
  view.instalments.map((row) => [
    money(row.state!.unpaidPenaltyCentavos),
    money(row.state!.unpaidInterestCentavos),
    money(row.state!.unpaidPrincipalCentavos),
    row.state!.status,
  ])

describe('the ledger', () => {
  it('E6 case B: charges the penalty and shows Overdue', async () => {
    const id = await made()
    clock = noon('2026-02-19')
    const view = await ledger(id)
    expect(view.asOf).toBe('2026-02-19')
    expect(view.figures).toEqual({
      status: 'active',
      totalOwedCentavos: c('13,108.33'),
      overdueCentavos: c('2,275.00'),
      unpaidPrincipalCentavos: c('10,000.00'),
      unpaidInterestCentavos: c('3,000.00'),
      unpaidPenaltyCentavos: c('108.33'),
      nextDue: { number: 1, dueDate: '2026-02-15', amountCentavos: c('2,275.00') },
    })
    expect(view.instalments[0]!.state).toMatchObject({ penaltyCentavos: c('108.33'), status: 'overdue' })
  })

  it('E7: partial then advance, with allocations', async () => {
    const id = await made()
    await payment(id, '2026-02-10', '1,000.00')
    await payment(id, '2026-02-15', '5,000.00')
    clock = noon('2026-02-15')
    const view = await ledger(id)
    expect(view.figures!.totalOwedCentavos).toBe(c('7,000.00'))
    expect(view.figures!.nextDue).toEqual({ number: 3, dueDate: '2026-04-15', amountCentavos: c('500.01') })
    expect(view.instalments.map((row) => row.state!.status)).toEqual([
      'paid',
      'paid',
      'partial',
      'upcoming',
      'upcoming',
      'upcoming',
    ])
    expect(view.entries[1]!.allocation!.cash).toEqual([
      { number: 1, penaltyCentavos: 0, interestCentavos: 0, principalCentavos: c('1,166.67') },
      { number: 2, penaltyCentavos: 0, interestCentavos: c('500.00'), principalCentavos: c('1,666.67') },
      { number: 3, penaltyCentavos: 0, interestCentavos: c('500.00'), principalCentavos: c('1,166.66') },
    ])
  })

  it('E8 case B: a payoff with a discount, fully paid', async () => {
    const id = await made()
    await payment(id, '2026-02-15', '2,166.67')
    await makeEvent(l1, id, {
      type: 'payoff',
      date: '2026-03-25',
      cash: c('8,241.66'),
      discount: c('2,700.00'),
      reason: 'early payoff',
    })
    const view = await ledger(id)
    expect(view.figures).toMatchObject({ status: 'fully_paid', totalOwedCentavos: 0, nextDue: null })
    expect(view.entries[1]).toMatchObject({ type: 'payoff', reason: 'early payoff', reversed: false })
    expect(view.entries[1]!.allocation!.discount.at(-1)).toEqual({
      number: 6,
      penaltyCentavos: 0,
      interestCentavos: c('500.00'),
      principalCentavos: c('91.67'),
    })
    expect(view.canCancel).toBe(false)
  })

  it('E9: a backdated payment, then its reversal', async () => {
    const id = await made()
    await payment(id, '2026-03-01', '2,275.00')
    const y = await payment(id, '2026-02-16', '2,166.67')
    clock = noon('2026-03-03')
    let view = await ledger(id)
    expect(view.figures!.totalOwedCentavos).toBe(c('8,558.33'))
    expect(unpaid(view)[2]).toEqual(['0.00', '391.67', '1,666.67', 'partial'])

    await makeEvent(l1, id, { type: 'reversal', target: y, reason: 'entered on the wrong loan', date: '2026-03-03' })
    view = await ledger(id)
    expect(view.figures!.totalOwedCentavos).toBe(c('10,833.33'))
    expect(view.entries.map((e) => [e.type, e.reversed, e.reversesEntryId, e.allocation !== null])).toEqual([
      ['payment', false, null, true],
      ['payment', true, null, false],
      ['reversal', false, y, false],
    ])
  })

  it('shows stored terms and schedule, and no figures, for a loan that cannot be calculated', async () => {
    const id = await made()
    await payment(id, '2026-02-10', '99,999.00')
    const view = await ledger(id)
    expect(view.figures).toBeNull()
    expect(view.canCancel).toBe(false)
    expect(view.instalments.map((row) => row.state)).toEqual(Array(6).fill(null))
    expect(view.instalments[0]!.principalCentavos).toBe(c('1,666.67'))
    expect(view.entries).toMatchObject([{ cashCentavos: c('99,999.00'), allocation: null }])

    expect((await list()).loans).toMatchObject([{ id, figures: null }])
    for (const status of ['active', 'fully_paid', 'cancelled']) {
      expect(await list({ status })).toMatchObject({ loans: [], total: 0 })
    }
    const before = await everything()
    const res = await cancel(id)
    expect(res.status).toBe(500)
    expect((await errorOf(res)).message).toContain('cannot be calculated')
    expect(await everything()).toBe(before)
    expect(logs.every((line) => !JSON.stringify(line).match(/Borrower|9999900|entered twice/))).toBe(true)
  })

  it('leaks no request key, author or other internals', async () => {
    const id = await made()
    await ok(cancel(id))
    const texts = await Promise.all(
      [call(`/api/loans/${id}`, { cookie: one }), call('/api/loans/search', { body: {}, cookie: one })].map(async (r) =>
        (await r).text(),
      ),
    )
    expect(texts.join()).not.toMatch(/requestKey|request_key|createdBy|created_by|loan-form-1|cancel-form-1|lenderId|lender_id/)
  })
})

describe('the list', () => {
  it('orders by latest release then latest saved, and filters before paging', async () => {
    const ids: number[] = []
    for (let i = 0; i < 53; i++) ids.push(await makeLoan(l1, { release: '2026-01-15' }))
    const old = await makeLoan(l1, { release: '2026-01-14' })
    // Three of them are cancelled, among them the oldest.
    for (const id of [ids[0]!, ids[1]!, old]) await makeEvent(l1, id, { type: 'cancel', reason: 'x', date: '2026-02-01' })

    const all = await list()
    expect(all).toMatchObject({ total: 54, page: 1, pageSize: 50, asOf: '2026-03-25' })
    expect(all.loans.map((l) => l.id)).toEqual([...ids].reverse().slice(0, 50))
    expect((await list({ page: 2 })).loans.map((l) => l.id)).toEqual([ids[2], ids[1], ids[0], old])
    expect(await list({ page: 9 })).toMatchObject({ loans: [], total: 54 })
    const cancelled = await list({ status: 'cancelled' })
    expect([cancelled.total, cancelled.loans.map((l) => l.id)]).toEqual([3, [ids[1], ids[0], old]])
    const active = await list({ status: 'active', page: 2 })
    expect([active.total, active.loans.map((l) => l.id)]).toEqual([51, [ids[2]]])
  })

  it('searches the borrower name or email literally, and shows the next due', async () => {
    await insert('borrowers', { lender_id: l1.id, name: 'Zed 100%_', mobile: '0900', request_key: key() }).run()
    const zed = await scalar('SELECT max(id) FROM borrowers')
    await insert('accounts', accountRow('borrower', 'zed@example.com', l1.id, zed)).run()
    await makeLoan(l1)
    const id = await makeLoan(l1, { borrowerId: zed })
    for (const search of ['zed', ' 100%_ ', 'ZED@EXAMPLE']) {
      expect((await list({ search })).loans.map((l) => l.id)).toEqual([id])
    }
    expect((await list({ search: '%' })).total).toBe(1)
    expect((await list({ search: 'nobody' })).total).toBe(0)
    expect((await list({ search: 'zed' })).loans[0]).toEqual({
      id,
      borrowerId: zed,
      borrowerName: 'Zed 100%_',
      releaseDate: '2026-01-15',
      principalCentavos: c('10,000.00'),
      figures: {
        status: 'active',
        totalOwedCentavos: c('13,216.66'),
        overdueCentavos: c('4,550.00'),
        nextDue: { number: 1, dueDate: '2026-02-15', amountCentavos: c('2,275.00') },
      },
    })
  })

  it.each([{ status: 'overdue' }, { status: 1 }, { page: 0 }, { page: 1.5 }, { page: '1' }, { search: 1 }, { search: 'x'.repeat(255) }])(
    'refuses %j',
    async (body) => {
      expect(await refusal(call('/api/loans/search', { body, cookie: one }))).toEqual([400, 'invalid_request'])
    },
  )

  it('and the ledger take a fixed number of reads however many loans there are', async () => {
    for (let i = 0; i < 5; i++) await makeLoan(l1)
    for (const body of [{}, { status: 'active' }]) {
      const batch = vi.spyOn(env.DB, 'batch')
      const prepare = vi.spyOn(env.DB, 'prepare')
      await list(body)
      expect(batch).toHaveBeenCalledTimes(1)
      // The session, the loan heads and the three reads of the batch.
      expect(prepare).toHaveBeenCalledTimes(5)
      batch.mockClear()
      prepare.mockClear()
      await ledger(1)
      expect(batch).toHaveBeenCalledTimes(1)
      expect(prepare).toHaveBeenCalledTimes(5)
      vi.restoreAllMocks()
    }
  })

  it('and every other figure carry the Manila day', async () => {
    await insert('accounts', accountRow('admin', 'admin@example.com', null)).run()
    const admin = await sessionFor(await scalar("SELECT id FROM accounts WHERE role = 'admin'"))
    await makeLoan(l1)
    clock = Date.parse('2026-03-25T16:00:00Z') / 1000
    const dates = [
      (await list()).asOf,
      (await ledger(1)).asOf,
      (await ok<{ asOf: string }>(call(`/api/borrowers/${l1.borrowerId}`, { cookie: one }))).asOf,
      (await ok<{ asOf: string }>(call('/api/borrowers/search', { body: {}, cookie: one }))).asOf,
      (await ok<{ asOf: string }>(call('/api/lenders', { cookie: admin }))).asOf,
    ]
    expect(dates).toEqual(Array(5).fill('2026-03-26'))
  })
})

describe('the seed', () => {
  it('reads as active, overdue, fully paid and cancelled', async () => {
    const lender = await makeLender('DEMA23')
    await ready(lender.accountId)
    for (const name of ['Ana', 'Ben', 'Cora']) {
      await insert('borrowers', { lender_id: lender.id, name, mobile: '0900', request_key: `seed-DEMA23-${name}` }).run()
      const id = await scalar('SELECT max(id) FROM borrowers')
      await insert('accounts', accountRow('borrower', `${name}@example.com`, lender.id, id)).run()
    }
    await env.DB.batch(seedLoanStatements('2026-03-25', 'DEMA23').map((statement) => env.DB.prepare(statement)))
    const cookie = await sessionFor(lender.accountId)
    const total = async (status: string) => (await list({ status }, cookie)).total
    expect([await total('active'), await total('fully_paid'), await total('cancelled')]).toEqual([3, 1, 1])
    const all = (await list({}, cookie)).loans
    expect(all.filter((l) => l.figures!.overdueCentavos > 0)).toHaveLength(2)
    for (const loan of all) expect((await ledger(loan.id, cookie)).figures).not.toBeNull()
  })
})
