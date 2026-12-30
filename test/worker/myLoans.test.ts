// A borrower's own loans (docs/data-model.md, "Borrower views, as built"). Figures are typed from the
// worked examples of docs/loan-rules.md; the clock is the test's own.
import { applyD1Migrations, env, reset } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  LoanLedgerResponse,
  LoanListResponse,
  MyLoanLedgerResponse,
  MyLoanListResponse,
} from '../../src/shared/api'
import { createApp } from '../../src/worker/app'
import { newPasswordHash, sha256Hex, TEMP_PASSWORD_SECONDS } from '../../src/worker/credentials.mjs'
import { readOwnLoan, readOwnLoans, type Ctx } from '../../src/worker/data'
import { accountRow, insert, key, makeEvent, makeLender, makeLoan, scalar, sql, type Lender } from './seed'

const origin = 'http://app.test'
const PASSWORD = 'correct horse battery'
const OTHER = 'another fine password'
const c = (figure: string) => Number(figure.replace(/[,.]/g, ''))
const noon = (date: string) => Date.parse(`${date}T12:00:00+08:00`) / 1000

let clock: number
let l1: Lender
let l2: Lender
/** The session of l1's first borrower, of l1 itself, and of l2's borrower. */
let mine: string
let lender: string
let theirs: string
let loan: number
let logs: unknown[][]

const app = createApp({ now: () => clock })

function call(path: string, cookie?: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...init.headers }
  if (cookie) headers.Cookie = cookie
  if (init.method && init.method !== 'GET') headers.Origin = origin
  if (init.body !== undefined) headers['Content-Type'] = 'application/json'
  const body = init.body === undefined ? undefined : JSON.stringify(init.body)
  return app.request(`${origin}${path}`, { method: init.method ?? 'GET', headers, body }, env)
}
const post = (path: string, body: unknown, cookie?: string) => call(path, cookie, { method: 'POST', body })

async function ok<T>(res: Response | Promise<Response>) {
  const answered = await res
  const body = await answered.json()
  expect([answered.status, body]).toEqual([200, expect.anything()])
  return body as T
}
/** Status and whole body, to compare one refusal with another. */
async function answered(res: Response | Promise<Response>) {
  const got = await res
  return [got.status, await got.text()]
}
async function status(res: Response | Promise<Response>) {
  return (await res).status
}

const list = (cookie = mine) => ok<MyLoanListResponse>(call('/api/my/loans', cookie))
const view = (id = loan, cookie = mine) => ok<MyLoanLedgerResponse>(call(`/api/my/loans/${id}`, cookie))
const lenderView = (id = loan) => ok<LoanLedgerResponse>(call(`/api/loans/${id}`, lender))

async function sessionFor(accountId: number, expiresAt = 4_000_000_000) {
  const token = `${accountId}-${key()}`.padEnd(43, 'x')
  await insert('sessions', {
    account_id: accountId,
    token_hash: await sha256Hex(token),
    created_at: 0,
    expires_at: expiresAt,
  }).run()
  return `__Host-session=${token}`
}

async function setPassword(accountId: number, temporary = false) {
  const stored = await newPasswordHash(env.APP_SECRET, PASSWORD)
  await sql(
    `UPDATE accounts SET password_hash = ?, password_salt = ?, hash_algorithm = ?, hash_cost = ?,
       must_change_password = ?, temp_expires_at = ?, password_set_at = ? WHERE id = ?`,
    stored.hash,
    stored.salt,
    stored.algorithm,
    stored.cost,
    temporary ? 1 : 0,
    temporary ? clock + TEMP_PASSWORD_SECONDS : null,
    clock,
    accountId,
  ).run()
}

/** Signs in with the password and returns the session cookie. */
async function signIn(email: string, lenderCode?: string) {
  const res = await post('/api/auth/sign-in', { email, password: PASSWORD, lenderCode })
  expect(res.status).toBe(200)
  return res.headers.get('set-cookie')!.split(';')[0]!
}

async function addBorrower(of: Lender, name: string, email: string) {
  await insert('borrowers', { lender_id: of.id, name, mobile: '09170000001', address: 'Hidden Street', request_key: key() }).run()
  const id = await scalar('SELECT max(id) FROM borrowers')
  await insert('accounts', accountRow('borrower', email, of.id, id)).run()
  const accountId = await scalar('SELECT id FROM accounts WHERE borrower_id = ?', id)
  await setPassword(accountId)
  return { id, accountId, cookie: await sessionFor(accountId) }
}

async function cancel(id: number, reason = 'entered twice') {
  await ok(post(`/api/loans/${id}/cancel`, { reason, requestKey: key() }, lender))
}
async function pay(amount: string, date: string, id = loan) {
  const seq = await scalar('SELECT coalesce(max(seq), 0) FROM loan_events WHERE loan_id = ?', id)
  const body = { date, amountCentavos: c(amount), seq, requestKey: key() }
  return (await ok<LoanLedgerResponse>(post(`/api/loans/${id}/payments`, body, lender))).entries.at(-1)!.id
}
async function undo(entry: number, id = loan) {
  const seq = await scalar('SELECT max(seq) FROM loan_events WHERE loan_id = ?', id)
  await ok(post(`/api/loans/${id}/entries/${entry}/reverse`, { seq, requestKey: key() }, lender))
}

const everything = async () =>
  JSON.stringify(
    await Promise.all(
      ['lenders', 'borrowers', 'accounts', 'sessions', 'loans', 'loan_events', 'audit_log'].map(
        async (table) => (await sql(`SELECT * FROM ${table}`).all()).results,
      ),
    ),
  )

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
  for (const id of [l1.accountId, l1.borrowerAccountId, l2.borrowerAccountId]) await setPassword(id)
  lender = await sessionFor(l1.accountId)
  mine = await sessionFor(l1.borrowerAccountId)
  theirs = await sessionFor(l2.borrowerAccountId)
  // E1 with penalty 5% and grace 3 days.
  loan = await makeLoan(l1)
})
afterEach(() => vi.restoreAllMocks())

describe('whose loans', () => {
  it('lists and opens only the signed-in borrower’s, also with one email at two lenders', async () => {
    // The same email at both lenders, and a second borrower at each.
    await sql("UPDATE accounts SET email = 'same@example.com' WHERE id IN (?, ?)", l1.borrowerAccountId, l2.borrowerAccountId).run()
    const second1 = await addBorrower(l1, 'Second One', 'second@example.com')
    const second2 = await addBorrower(l2, 'Second Two', 'second@example.com')
    const loans = {
      mine: loan,
      second1: await makeLoan(l1, { borrowerId: second1.id }),
      theirs: await makeLoan(l2),
      second2: await makeLoan(l2, { borrowerId: second2.id }),
    }
    const cookies = {
      mine: await signIn('same@example.com', 'TAMA23'),
      second1: second1.cookie,
      theirs: await signIn('same@example.com', 'BUKAS4'),
      second2: second2.cookie,
    }
    for (const who of Object.keys(loans) as (keyof typeof loans)[]) {
      const cookie = cookies[who]
      expect((await list(cookie)).loans.map((l) => l.id)).toEqual([loans[who]])
      expect((await view(loans[who], cookie)).lenderName).toBe(who.startsWith('mine') || who === 'second1' ? 'Lender TAMA23' : 'Lender BUKAS4')
      const missing = await answered(call('/api/my/loans/999999', cookie))
      expect(missing[0]).toBe(404)
      for (const [other, id] of Object.entries(loans)) {
        if (other !== who) expect([who, other, await answered(call(`/api/my/loans/${id}`, cookie))]).toEqual([who, other, missing])
      }
    }
  })

  it('answers any id that is not a row’s with 404', async () => {
    for (const id of ['0', '-1', '1.5', 'abc', `0${loan}`, '1e3', '99999999999999999999', '%20', '999999']) {
      expect([id, await status(call(`/api/my/loans/${id}`, mine))]).toEqual([id, 404])
    }
    expect(await status(call('/api/my/loans/', mine))).toBe(404)
    expect(await status(call('/api/my', mine))).toBe(404)
  })

  it('takes no borrower or lender from the request', async () => {
    const otherLoan = await makeLoan(l2)
    const query = `?borrowerId=${l2.borrowerId}&lenderId=${l2.id}`
    const headers = { 'X-Borrower-Id': String(l2.borrowerId), 'X-Lender-Id': String(l2.id) }
    const got = await ok<MyLoanListResponse>(call(`/api/my/loans${query}`, mine, { headers }))
    expect(got.loans.map((l) => l.id)).toEqual([loan])
    expect(await status(call(`/api/my/loans/${otherLoan}${query}`, mine, { headers }))).toBe(404)
  })

  it('is scoped by the session again in the data functions', async () => {
    const borrower: Ctx = { accountId: l1.borrowerAccountId, role: 'borrower', lenderId: l1.id, borrowerId: l1.borrowerId, mustChangePassword: false }
    const otherLoan = await makeLoan(l2)
    expect((await readOwnLoans(env.DB, borrower)).map((l) => l.id)).toEqual([loan])
    expect(await readOwnLoan(env.DB, borrower, otherLoan)).toBeNull()
    expect(await readOwnLoan(env.DB, { ...borrower, borrowerId: l2.borrowerId }, loan)).toBeNull()
    expect(await readOwnLoan(env.DB, { ...borrower, lenderId: l2.id }, loan)).toBeNull()
    for (const wrong of [{ role: 'lender' }, { role: 'admin' }, { borrowerId: null }, { lenderId: null }] as Partial<Ctx>[]) {
      await expect(async () => readOwnLoans(env.DB, { ...borrower, ...wrong })).rejects.toThrow('borrower only')
      await expect(async () => readOwnLoan(env.DB, { ...borrower, ...wrong }, loan)).rejects.toThrow('borrower only')
    }
  })
})

describe('who may call', () => {
  const routes = () => ['/api/my/loans', `/api/my/loans/${loan}`]

  it('refuses signed out, expired, temporary and expired temporary sessions', async () => {
    // The database judges a temporary password by its own clock.
    clock = Math.floor(Date.now() / 1000)
    const expired = await sessionFor(l1.borrowerAccountId, clock)
    for (const path of routes()) {
      expect(await status(call(path))).toBe(401)
      expect(await status(call(path, expired))).toBe(401)
    }
    await setPassword(l1.borrowerAccountId, true)
    const temporary = await sessionFor(l1.borrowerAccountId)
    for (const path of routes()) {
      const res = await call(path, temporary)
      expect([res.status, await res.text()]).toEqual([403, expect.stringContaining('password_change_required')])
    }
    clock += TEMP_PASSWORD_SECONDS
    for (const path of routes()) expect(await status(call(path, temporary))).toBe(401)
  })

  it('keeps a borrower out of the lender’s view of their own record and loan', async () => {
    expect(await status(call(`/api/borrowers/${l1.borrowerId}`, mine))).toBe(403)
    expect(await status(call(`/api/loans/${loan}`, mine))).toBe(403)
  })

  it('ends with the sessions when the lender resets the password or changes the email', async () => {
    expect(await status(call('/api/my/loans', mine))).toBe(200)
    await ok(post(`/api/borrowers/${l1.borrowerId}/reset-password`, {}, lender))
    expect(await status(call('/api/my/loans', mine))).toBe(401)

    await setPassword(l1.borrowerAccountId)
    const again = await sessionFor(l1.borrowerAccountId)
    const details = { name: 'Borrower', email: 'moved@example.com', mobile: '09170000000', address: '' }
    await ok(post(`/api/borrowers/${l1.borrowerId}/update`, details, lender))
    expect(await status(call(`/api/my/loans/${loan}`, again))).toBe(401)
  })
})

describe('what is told', () => {
  const keys = (value: object) => Object.keys(value).sort()
  const LOAN_KEYS = [
    'downPaymentCentavos', 'dueDays', 'feeTotalCentavos', 'fees', 'firstDueDate', 'graceDays', 'id',
    'loanAmountCentavos', 'method', 'moneyReleasedCentavos', 'penaltyBp', 'principalCentavos', 'rateBp',
    'releaseDate', 'scheduleType', 'termMonths', 'totalInterestCentavos',
  ]
  const SHARE_KEYS = ['interestCentavos', 'number', 'penaltyCentavos', 'principalCentavos']

  function exactly(got: MyLoanLedgerResponse) {
    expect(keys(got)).toEqual(['asOf', 'borrowerName', 'cancelDate', 'figures', 'instalments', 'lenderName', 'loan', 'payments'])
    expect(keys(got.loan)).toEqual(LOAN_KEYS)
    for (const fee of got.loan.fees) expect(keys(fee)).toEqual(['amountCentavos', 'kind', 'name', 'percentBp'])
    expect(keys(got.figures!)).toEqual([
      'nextDue', 'overdueCentavos', 'status', 'totalOwedCentavos', 'unpaidInterestCentavos',
      'unpaidPenaltyCentavos', 'unpaidPrincipalCentavos',
    ])
    if (got.figures!.nextDue) expect(keys(got.figures!.nextDue)).toEqual(['amountCentavos', 'dueDate', 'number'])
    for (const row of got.instalments) {
      expect(keys(row)).toEqual([
        'balanceCentavos', 'dueDate', 'interestCentavos', 'number', 'principalCentavos', 'state', 'totalCentavos',
      ])
      expect(keys(row.state!)).toEqual([
        'penaltyCentavos', 'status', 'unpaidCentavos', 'unpaidInterestCentavos', 'unpaidPenaltyCentavos',
        'unpaidPrincipalCentavos',
      ])
    }
    for (const payment of got.payments) {
      expect(keys(payment)).toEqual(['allocation', 'cashCentavos', 'date', 'undone'])
      for (const share of payment.allocation ?? []) expect(keys(share)).toEqual(SHARE_KEYS)
    }
  }

  it('has exactly the named fields, with a payment, an undone one and a cancelled loan', async () => {
    await undo(await pay('1,000.00', '2026-02-10'))
    await pay('2,000.00', '2026-02-20')
    const cancelled = await makeLoan(l1)
    await cancel(cancelled)

    const all = await list()
    expect(keys(all)).toEqual(['asOf', 'borrowerName', 'lenderName', 'loans'])
    for (const item of all.loans) {
      expect(keys(item)).toEqual(['figures', 'id', 'principalCentavos', 'releaseDate'])
      expect(keys(item.figures!)).toEqual(['nextDue', 'overdueCentavos', 'status', 'totalOwedCentavos'])
    }
    const paid = await view(loan)
    exactly(paid)
    expect(paid.payments).toHaveLength(2)
    exactly(await view(cancelled))
  })

  it('never carries a reason, request key, author or another person’s details', async () => {
    await sql("UPDATE borrowers SET mobile = '09179998888', address = 'Secret Address 7' WHERE id = ?", l1.borrowerId).run()
    await addBorrower(l1, 'Somebody Else', 'somebody.else@example.com')
    await makeEvent(l1, loan, { date: '2026-02-01', cash: 100, requestKey: 'secret-request-key-1' })
    const paid = await scalar('SELECT max(id) FROM loan_events')
    await makeEvent(l1, loan, { type: 'reversal', target: paid, date: '2026-02-02', reason: 'secret undo reason' })
    const cancelled = await makeLoan(l1, { requestKey: 'secret-request-key-2' })
    await cancel(cancelled, 'secret cancel reason')

    const bodies: string[] = []
    for (const path of ['/api/my/loans', `/api/my/loans/${loan}`, `/api/my/loans/${cancelled}`]) {
      const res = await call(path, mine)
      expect(res.status).toBe(200)
      bodies.push(await res.text())
    }
    const seen = bodies.join() + JSON.stringify(logs)
    for (const hidden of [
      'secret', 'reason', 'requestKey', 'createdBy', 'borrowerId', 'lenderCode', 'canCancel', '"seq"', 'discount',
      '"TAMA23"', 'tama23@example.com', '09179998888', 'Secret Address', 'Somebody Else', 'somebody.else',
    ]) {
      expect([hidden, seen.includes(hidden)]).toEqual([hidden, false])
    }
  })

  it('shows a cancelled loan as owing nothing, with its date and no reason', async () => {
    await cancel(loan)
    const [item] = (await list()).loans
    expect(item!.figures).toEqual({ status: 'cancelled', totalOwedCentavos: 0, overdueCentavos: 0, nextDue: null })
    const got = await view()
    expect([got.cancelDate, got.figures!.status, got.payments]).toEqual(['2026-03-25', 'cancelled', []])
    expect(got.instalments.every((row) => row.state!.status === null)).toBe(true)
  })

  it('lists payments only, the undone one marked and without a split', async () => {
    await undo(await pay('1,000.00', '2026-02-10'))
    await pay('2,166.67', '2026-02-15')
    expect((await view()).payments).toEqual([
      { date: '2026-02-10', cashCentavos: c('1,000.00'), undone: true, allocation: null },
      {
        date: '2026-02-15',
        cashCentavos: c('2,166.67'),
        undone: false,
        allocation: [{ number: 1, penaltyCentavos: 0, interestCentavos: c('500.00'), principalCentavos: c('1,666.67') }],
      },
    ])
  })
})

describe('the figures', () => {
  /** Both sides of one loan must agree on everything a borrower is told. */
  async function same(id: number) {
    const [own, theirsOfIt] = [await view(id), await lenderView(id)]
    const { borrower, ...terms } = theirsOfIt.loan
    expect(own.asOf).toBe(theirsOfIt.asOf)
    expect(own.borrowerName).toBe(borrower.name)
    expect(own.loan).toEqual(terms)
    expect(own.figures).toEqual(theirsOfIt.figures)
    expect(own.instalments).toEqual(theirsOfIt.instalments)
    expect(own.payments).toEqual(
      theirsOfIt.entries
        .filter((e) => e.type === 'payment')
        .map((e) => ({ date: e.date, cashCentavos: e.cashCentavos, undone: e.reversed, allocation: e.allocation && e.allocation.cash })),
    )
    expect(own.cancelDate).toBe(theirsOfIt.cancellation?.date ?? null)
    return own
  }

  it('equal the lender’s for a loan with a penalty, partial, undone, paid ahead, paid off and cancelled', async () => {
    const penalty = loan
    const partial = await makeLoan(l1)
    await pay('1,000.00', '2026-02-10', partial)
    const undone = await makeLoan(l1)
    await undo(await pay('5,000.00', '2026-02-15', undone), undone)
    const ahead = await makeLoan(l1)
    await pay('5,000.00', '2026-02-15', ahead)
    const paidOff = await makeLoan(l1)
    await pay('13,000.00', '2026-02-15', paidOff)
    const cancelled = await makeLoan(l1)
    await cancel(cancelled)
    for (const id of [penalty, partial, undone, ahead, paidOff, cancelled]) await same(id)

    // A semi-monthly loan with fees, made the way the app makes one.
    const created = await ok<{ loanId: number }>(
      post(
        `/api/borrowers/${l1.borrowerId}/loans`,
        {
          loanAmountCentavos: c('12,345.67'), downPaymentCentavos: 0, rateBp: 300, termMonths: 3, method: 'diminishing',
          scheduleType: 'semi_monthly', dueDays: [15, 30], releaseDate: '2026-01-20', firstDueDate: '2026-01-30',
          penaltyBp: 500, graceDays: 3, fees: [{ name: 'Processing fee', kind: 'percent', percentBp: 250 }],
          requestKey: key(),
        },
        lender,
      ),
    )
    expect((await same(created.loanId)).loan.dueDays).toEqual([15, 30])

    const theirList = await ok<LoanListResponse>(post('/api/loans/search', {}, lender))
    const own = await list()
    expect(own.asOf).toBe(theirList.asOf)
    expect(own.loans).toEqual(
      theirList.loans.map(({ id, releaseDate, principalCentavos, figures }) => ({ id, releaseDate, principalCentavos, figures })),
    )
  })

  it('change with the Manila day and the grace days', async () => {
    const at = async (utc: string) => {
      clock = Date.parse(utc) / 1000
      const got = await same(loan)
      return [got.asOf, got.instalments[0]!.state!.status, got.figures!.unpaidPenaltyCentavos]
    }
    // Instalment 1 is due 15 Feb and charged on 19 Feb.
    expect(await at('2026-02-15T15:59:59Z')).toEqual(['2026-02-15', 'due_today', 0])
    expect(await at('2026-02-15T16:00:00Z')).toEqual(['2026-02-16', 'overdue', 0])
    expect(await at('2026-02-18T16:00:00Z')).toEqual(['2026-02-19', 'overdue', c('108.33')])
  })

  it('are null for a loan that cannot be calculated, and only for it', async () => {
    const bad = await makeLoan(l1)
    // The database allows this; the rules do not: more cash than the loan can take.
    await makeEvent(l1, bad, { date: '2026-02-10', cash: c('99,999.00') })
    const items = (await list()).loans
    expect(items.map((l) => [l.id, l.figures === null])).toEqual([[bad, true], [loan, false]])
    const got = await view(bad)
    expect(got.figures).toBeNull()
    expect(got.loan.principalCentavos).toBe(c('10,000.00'))
    expect(got.instalments).toHaveLength(6)
    expect(got.instalments.every((row) => row.state === null)).toBe(true)
    expect(got.payments).toEqual([{ date: '2026-02-10', cashCentavos: c('99,999.00'), undone: false, allocation: null }])
  })
})

describe('the list', () => {
  it('is empty for a borrower with no loans', async () => {
    expect(await list(theirs)).toEqual({ asOf: '2026-03-25', lenderName: 'Lender BUKAS4', borrowerName: 'Borrower', loans: [] })
  })

  it('has every loan, latest release first, then latest saved, in as many queries as for one', async () => {
    const used = async () => {
      const batch = vi.spyOn(env.DB, 'batch')
      const prepare = vi.spyOn(env.DB, 'prepare')
      await list()
      const counts = [batch.mock.calls.length, prepare.mock.calls.length]
      batch.mockRestore()
      prepare.mockRestore()
      return counts
    }
    const few = await used()
    const older = await makeLoan(l1, { release: '2026-01-02' })
    const newer = await makeLoan(l1, { release: '2026-01-20' })
    const same = await makeLoan(l1)
    for (let n = 0; n < 50; n++) await makeLoan(l1, { release: '2026-01-01' })
    const ids = (await list()).loans.map((l) => l.id)
    expect(ids).toHaveLength(54)
    expect(ids.slice(0, 4)).toEqual([newer, same, loan, older])
    expect(await used()).toEqual(few)
    expect(few[0]).toBe(1)
  })
})

describe('read only', () => {
  it('takes no write and changes nothing by reading', async () => {
    await pay('1,000.00', '2026-02-10')
    const before = await everything()
    await list()
    await view()
    for (const path of ['/api/my/loans', `/api/my/loans/${loan}`]) {
      expect(await status(call(path, mine, { method: 'HEAD' }))).toBe(200)
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const res = await call(path, mine, { method, body: {} })
        expect([method, res.status, res.headers.get('allow'), res.headers.get('cache-control')]).toEqual([
          method,
          405,
          'GET, HEAD',
          'no-store',
        ])
      }
    }
    expect(await everything()).toBe(before)
  })

  it('answers errors in the usual shape, without internals and never stored', async () => {
    const notFound = await call('/api/my/loans/999999', mine)
    expect([notFound.status, notFound.headers.get('cache-control'), await notFound.json()]).toEqual([
      404,
      'no-store',
      { error: { code: 'not_found', message: 'Not found.' } },
    ])
    vi.spyOn(env.DB, 'batch').mockRejectedValue(new Error('D1_ERROR: secret table detail'))
    const broken = await call('/api/my/loans', mine)
    expect([broken.status, broken.headers.get('cache-control'), await broken.json()]).toEqual([
      500,
      'no-store',
      { error: { code: 'internal_error', message: 'Something went wrong.' } },
    ])
  })
})

describe('a suspended lender', () => {
  const suspend = () => sql("UPDATE lenders SET status = 'suspended' WHERE id = ?", l1.id).run()

  it('leaves its borrowers viewing, during a session and after a new sign-in, with penalties going on', async () => {
    await suspend()
    expect((await list()).loans).toHaveLength(1)
    const email = 'b.tama23@example.com'
    const cookie = await signIn(email, 'TAMA23')
    clock = noon('2026-04-19')
    const fresh = await sessionFor(l1.borrowerAccountId)
    // Instalments 1 to 3 are charged.
    expect((await view(loan, fresh)).figures!.unpaidPenaltyCentavos).toBe(3 * c('108.33'))

    clock = noon('2026-03-25')
    const changed = await post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: OTHER }, cookie)
    expect(changed.status).toBe(200)
    const next = changed.headers.get('set-cookie')!.split(';')[0]!
    expect((await view(loan, next)).loan.id).toBe(loan)
    expect(await status(post('/api/auth/sign-out', {}, next))).toBe(200)
    expect(await status(call('/api/my/loans', next))).toBe(401)
  })

  it('makes no difference once it is reactivated', async () => {
    const before = await view()
    await suspend()
    expect(await view()).toEqual(before)
    await sql("UPDATE lenders SET status = 'active' WHERE id = ?", l1.id).run()
    expect(await view()).toEqual(before)
  })
})
