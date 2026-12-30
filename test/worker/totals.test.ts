// The admin's totals through the API and the real schema (U7). Expected figures are typed from
// docs/loan-rules.md; the clock is the test's own.
import { applyD1Migrations, env, reset } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seedLoanStatements } from '../../scripts/seed-loans.mjs'
import type { LenderListItem, LenderSummary } from '../../src/shared/api'
import { createApp } from '../../src/worker/app'
import { readLoanBooks, type Ctx } from '../../src/worker/data'
import { planLoan, type LoanTerms } from '../../src/worker/engine/schedule'
import { accountRow, insert, key, makeEvent, makeLender, makeLoan, scalar, sql, type Lender } from './seed'

const origin = 'http://app.test'

/** A figure as the sheet writes it ('10,000.00') in centavos. */
const c = (figure: string) => Number(figure.replace(/[,.]/g, ''))

/** Midday in Manila on the given day. */
const noon = (date: string) => Date.parse(`${date}T12:00:00+08:00`) / 1000

let clock: number
let adminId: number
let cookie: string
let logged: unknown[][]

const app = createApp({ now: () => clock })

async function sha256(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** A session stored directly; sign-in has its own tests. The sessions trigger reads the real clock. */
async function sessionFor(accountId: number) {
  const token = `${accountId}-${key()}`.padEnd(43, 'x')
  await insert('sessions', {
    account_id: accountId,
    token_hash: await sha256(token),
    created_at: 0,
    expires_at: 4_000_000_000,
  }).run()
  return `__Host-session=${token}`
}

async function setUp() {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
  await insert('accounts', accountRow('admin', 'admin@example.com', null)).run()
  adminId = await scalar("SELECT id FROM accounts WHERE role = 'admin'")
  cookie = await sessionFor(adminId)
}

beforeEach(async () => {
  clock = noon('2026-03-25')
  logged = []
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    logged.push(args)
  })
  await setUp()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await reset()
})

const call = (path: string, options: { method?: string; as?: string; body?: unknown } = {}) =>
  app.request(
    `${origin}${path}`,
    {
      method: options.method ?? 'GET',
      headers: {
        Cookie: options.as ?? cookie,
        ...(options.method && { Origin: origin }),
        ...(options.body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    },
    env,
  )

async function list(): Promise<LenderListItem[]> {
  const res = await call('/api/lenders')
  expect(res.status).toBe(200)
  return ((await res.json()) as { lenders: LenderListItem[] }).lenders
}
const totalsOf = async () => Object.fromEntries((await list()).map((lender) => [lender.code, lender.totals]))

const totals = (activeLoans: number, principal: string, overdue: string) => ({
  activeLoans,
  principalOutstandingCentavos: c(principal),
  overdueCentavos: c(overdue),
})
const none = totals(0, '0.00', '0.00')

/** The lenders, logins and borrowers the seed's loans belong to. */
async function seeded(today: string) {
  for (const [code, borrowers] of [['DEMA23', ['Ana', 'Ben', 'Cora']], ['SHUT23', ['Ana']], ['NEAT23', []]] as const) {
    await insert('lenders', { code, name: code, request_key: key() }).run()
    const id = await scalar('SELECT id FROM lenders WHERE code = ?', code)
    await insert('accounts', accountRow('lender', `${code}@example.com`, id)).run()
    for (const name of borrowers) {
      await insert('borrowers', { lender_id: id, name, mobile: '0900', request_key: `seed-${code}-${name}` }).run()
    }
    const statements = seedLoanStatements(today, code)
    if (statements.length) await env.DB.batch(statements.map((statement) => env.DB.prepare(statement)))
    if (code === 'SHUT23') await sql("UPDATE lenders SET status = 'suspended' WHERE code = 'SHUT23'").run()
  }
}

describe('admin totals', () => {
  // Month ends and a leap day move the seed's relative dates around.
  it.each(['2024-02-29', '2024-04-09', '2025-03-01', '2025-05-31', '2026-03-25', '2026-12-29'])(
    'equal the sheet for the seed made on %s',
    async (today) => {
      clock = noon(today)
      await seeded(today)
      // 5,500.00 (E7) + 8,333.33 (E8) + 10,000.00 (E2); overdue 2,275.00 (E8) + 1,970.17 (E2, in grace).
      // Paid off (E8 case A) and cancelled loans add nothing.
      expect(await totalsOf()).toEqual({
        DEMA23: totals(3, '23,833.33', '4,245.17'),
        // E5, suspended lender: 2 x (3,795.49 + penalty 189.77).
        SHUT23: totals(1, '20,333.00', '7,970.52'),
        NEAT23: none,
      })
    },
  )

  it('are worked out as of the Manila day, which starts at 16:00 UTC', async () => {
    const lender = await makeLender('TAMA23')
    await makeLoan(lender)
    const overdueAt = async (utc: string) => {
      clock = Date.parse(utc) / 1000
      return (await totalsOf()).TAMA23!.overdueCentavos
    }
    // Due 15 Feb: Due today until Manila midnight, then Overdue, then charged on 19 Feb.
    expect(await overdueAt('2026-02-15T15:59:59Z')).toBe(0)
    expect(await overdueAt('2026-02-15T16:00:00Z')).toBe(c('2,166.67'))
    expect(await overdueAt('2026-02-18T15:59:59Z')).toBe(c('2,166.67'))
    expect(await overdueAt('2026-02-18T16:00:00Z')).toBe(c('2,275.00'))
  })

  it('use the saved schedule, not the terms', async () => {
    const lender = await makeLender('TAMA23')
    // By 25 Mar instalments 1 and 2 are late, each 2,166.67 + 108.33 (E6).
    // The terms say 5% flat; the saved rows say 500.00 interest whatever the rate column says.
    await makeLoan(lender, { columns: { rate_bp: 900 } })
    expect((await totalsOf()).TAMA23).toEqual(totals(1, '10,000.00', '4,550.00'))
  })

  it('mark only the lender whose loan cannot be calculated, and nothing else stops', async () => {
    const good = await makeLender('TAMA23')
    const bad = await makeLender('BUKAS4')
    await makeLoan(good)
    await makeLoan(bad)
    const broken = await makeLoan(bad)
    // The database allows this; the rules do not: more cash than the loan can take.
    await makeEvent(bad, broken, { date: '2026-02-10', cash: c('99,999.00') })

    expect(await totalsOf()).toEqual({ TAMA23: totals(1, '10,000.00', '4,550.00'), BUKAS4: null })
    expect(logged).toEqual([
      ['lender totals unavailable', bad.id, 'inconsistent loan data: a payment has more cash than there is to pay'],
    ])

    for (const action of ['suspend', 'reactivate', 'reset-password']) {
      expect((await call(`/api/lenders/${bad.id}/${action}`, { method: 'POST' })).status).toBe(200)
    }
  })

  it('leave the answers of the lender writes as they were', async () => {
    const lender = await makeLender('TAMA23')
    await makeLoan(lender)
    const res = await call(`/api/lenders/${lender.id}/suspend`, { method: 'POST' })
    const answer = (await res.json()) as { lender: LenderSummary }
    expect(Object.keys(answer.lender).sort()).toEqual(['borrowerCount', 'code', 'email', 'id', 'name', 'status'])
  })

  it('carry nothing about borrowers, and reading them writes nothing', async () => {
    await seeded('2026-03-25')
    const tables = ['loans', 'instalments', 'loan_events', 'audit_log', 'lenders', 'borrowers', 'accounts', 'sessions']
    const counts = () => Promise.all(tables.map((table) => scalar(`SELECT count(*) FROM ${table}`)))
    const before = await counts()
    const body = await (await call('/api/lenders')).text()
    expect(await counts()).toEqual(before)
    expect(body).not.toMatch(/Ana|Ben|Cora|early payoff|entered twice|seed-loan|0900/)

    const books = await readLoanBooks(env.DB, { accountId: adminId, role: 'admin' } as Ctx)
    expect(JSON.stringify([...books])).not.toMatch(/Ana|Ben|Cora|early payoff|entered twice|seed-|reason|borrower/i)
  })

  it('take one batch however many loans there are', async () => {
    for (const code of ['TAMA23', 'BUKAS4', 'DEMA23']) {
      const lender: Lender = await makeLender(code)
      await makeLoan(lender)
      await makeLoan(lender)
    }
    const batch = vi.spyOn(env.DB, 'batch')
    const prepare = vi.spyOn(env.DB, 'prepare')
    await list()
    expect(batch).toHaveBeenCalledTimes(1)
    expect(batch.mock.calls[0]![0]).toHaveLength(3)
    // The session, the lender list and the three reads of the batch.
    expect(prepare).toHaveBeenCalledTimes(5)
  })

  it('are refused to everyone but the admin', async () => {
    const lender = await makeLender('TAMA23')
    await makeLoan(lender)
    await sql(
      `UPDATE accounts SET password_hash = ?, must_change_password = 0, temp_expires_at = NULL WHERE lender_id = ?`,
      'c'.repeat(64),
      lender.id,
    ).run()
    for (const [as, status] of [
      ['', 401],
      [await sessionFor(lender.accountId), 403],
      [await sessionFor(lender.borrowerAccountId), 403],
    ] as const) {
      const res = await call('/api/lenders', { as })
      expect(res.status).toBe(status)
      expect(await res.text()).not.toContain('Centavos')
    }
    const self = await (await call('/api/lender/self', { as: await sessionFor(lender.accountId) })).text()
    expect(self).not.toContain('Centavos')

    await expect(readLoanBooks(env.DB, { accountId: lender.accountId, role: 'lender' } as Ctx)).rejects.toThrow('admin only')
  })
})

describe('the database accepts what the engine plans', () => {
  const base: LoanTerms = {
    loanAmount: c('10,000.00'),
    downPayment: 0,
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
  const semi = { scheduleType: 'semi_monthly', dueDays: [31, 15], releaseDate: '2026-02-01', firstDueDate: '2026-02-28' } as const

  it.each<[string, Partial<LoanTerms>]>([
    ['the smallest loan', { loanAmount: c('100.00'), rateBp: 0, termMonths: 1 }],
    ['the largest diminishing loan', { loanAmount: c('10,000,000.00'), downPayment: c('9,000,000.00'), rateBp: 2000, termMonths: 60, method: 'diminishing', ...semi, dueDays: [31, 15] }],
    ['the longest flat loan with ten fees', { loanAmount: c('1,000,000.00'), rateBp: 2000, termMonths: 60, ...semi, dueDays: [15, 31], penaltyBp: 2500, graceDays: 30, fees: Array.from({ length: 10 }, (_, i) => ({ name: `Fee ${i}`, kind: 'percent' as const, percentBp: 999 })) }],
    ['a half-centavo percent fee', { loanAmount: c('20,333.00'), fees: [{ name: 'Processing', kind: 'percent', percentBp: 250 }] }],
  ])('%s', async (_, change) => {
    const terms = { ...base, ...change }
    const result = planLoan(terms, '2026-03-25')
    if (!result.ok) throw new Error(result.code)
    const { plan } = result
    const lender = await makeLender('TAMA23')
    const loanId = '(SELECT id FROM loans WHERE request_key = ?1)'
    const child = (query: string, ...values: unknown[]) => sql(query, 'planned-loan', lender.id, ...values)

    await env.DB.batch([
      insert('loans', {
        lender_id: lender.id,
        borrower_id: lender.borrowerId,
        request_key: 'planned-loan',
        loan_amount_centavos: terms.loanAmount,
        down_payment_centavos: terms.downPayment,
        principal_centavos: plan.principal,
        fee_count: plan.fees.length,
        fee_total_centavos: plan.feeTotal,
        money_released_centavos: plan.moneyReleased,
        rate_bp: terms.rateBp,
        term_months: terms.termMonths,
        method: terms.method,
        schedule_type: terms.scheduleType,
        due_day_1: plan.dueDays?.[0] ?? null,
        due_day_2: plan.dueDays?.[1] ?? null,
        instalment_count: plan.instalmentCount,
        release_date: terms.releaseDate,
        first_due_date: terms.firstDueDate,
        penalty_bp: terms.penaltyBp,
        grace_days: terms.graceDays,
        created_by: lender.accountId,
      }),
      ...plan.fees.map((fee, i) =>
        child(
          `INSERT INTO loan_fees (lender_id, loan_id, position, name, kind, percent_bp, amount_centavos)
           VALUES (?2, ${loanId}, ?3, ?4, ?5, ?6, ?7)`,
          i + 1,
          fee.name,
          fee.kind,
          fee.percentBp,
          fee.amount,
        ),
      ),
      ...plan.instalments.map((row) =>
        child(
          `INSERT INTO instalments (lender_id, loan_id, number, due_date, principal_centavos, interest_centavos)
           VALUES (?2, ${loanId}, ?3, ?4, ?5, ?6)`,
          row.number,
          row.dueDate,
          row.principal,
          row.interest,
        ),
      ),
      child(`INSERT INTO loan_seals (loan_id, lender_id) VALUES (${loanId}, ?2)`),
    ])
    expect(await scalar('SELECT count(*) FROM loan_seals')).toBe(1)
  })
})
