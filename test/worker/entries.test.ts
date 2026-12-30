// Payments, undoing them and the lender's due list (docs/data-model.md, "Entries, as built").
// Figures are typed from the worked examples of docs/loan-rules.md; the clock is the test's own.
import { applyD1Migrations, env, reset } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seedLoanStatements } from '../../scripts/seed-loans.mjs'
import type {
  DueListResponse,
  EntryPreviewResponse,
  LoanLedgerResponse,
  PaymentPreviewResponse,
} from '../../src/shared/api'
import { createApp } from '../../src/worker/app'
import { sha256Hex } from '../../src/worker/credentials.mjs'
import { accountRow, insert, key, makeEvent, makeLender, makeLoan, scalar, sql, type Lender } from './seed'

const origin = 'http://app.test'
const c = (figure: string) => Number(figure.replace(/[,.]/g, ''))
const noon = (date: string) => Date.parse(`${date}T12:00:00+08:00`) / 1000

let clock: number
let l1: Lender
let l2: Lender
let one: string
let two: string
let loan: number
let logs: unknown[][]

const app = createApp({ now: () => clock })

function post(path: string, body: unknown, cookie = one) {
  return app.request(
    `${origin}${path}`,
    { method: 'POST', headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    env,
  )
}
const get = (path: string, cookie = one) => app.request(`${origin}${path}`, { headers: { Cookie: cookie } }, env)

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

const rows = async (query: string) => (await sql(query).all<Record<string, unknown>>()).results
const everything = async () =>
  JSON.stringify(await Promise.all(['loan_events', 'audit_log'].map((t) => rows(`SELECT * FROM ${t}`))))
const count = (table: string) => scalar(`SELECT count(*) FROM ${table}`)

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

const pay = (date: string, amount: string) => ({ date, amountCentavos: c(amount) })
const url = (id: number) => `/api/loans/${id}`
const seqOf = (id = loan) => scalar('SELECT coalesce(max(seq), 0) FROM loan_events WHERE loan_id = ?', id)

const previewPay = (body: object, id = loan) => post(`${url(id)}/payments/preview`, body)
const previewUndo = (entry: number, id = loan) => post(`${url(id)}/entries/${entry}/reverse/preview`, {})

/** A confirmation with the current seq and a fresh key, unless the body says otherwise. */
const confirm = async (body: object, id: number) => ({ seq: await seqOf(id), requestKey: key(), ...body })
const sendPay = async (body: object, id = loan) => post(`${url(id)}/payments`, await confirm(body, id))
const sendUndo = async (entry: number, body: object = {}, id = loan) =>
  post(`${url(id)}/entries/${entry}/reverse`, await confirm(body, id))

const lastEntry = (view: LoanLedgerResponse) => view.entries.at(-1)!.id

/** Preview then confirm, as the screen does: what was shown is what is recorded. */
async function payment(date: string, amount?: string) {
  const shown = await ok<PaymentPreviewResponse>(previewPay(amount === undefined ? { date } : pay(date, amount)))
  const view = await ok<LoanLedgerResponse>(sendPay({ date, amountCentavos: shown.cashCentavos, seq: shown.seq }))
  const entry = view.entries.at(-1)!
  expect([entry.date, entry.cashCentavos, entry.allocation!.cash]).toEqual([
    shown.date,
    shown.cashCentavos,
    shown.allocation,
  ])
  expect([view.figures!.status, view.figures!.totalOwedCentavos]).toEqual([
    shown.after.status,
    shown.after.totalOwedCentavos,
  ])
  return view
}
async function undo(entry: number) {
  const shown = await ok<EntryPreviewResponse>(previewUndo(entry))
  const view = await ok<LoanLedgerResponse>(sendUndo(entry))
  expect([view.figures!.status, view.figures!.totalOwedCentavos]).toEqual([
    shown.after.status,
    shown.after.totalOwedCentavos,
  ])
  return { view, shown }
}

const owed = (view: LoanLedgerResponse) => view.figures!.totalOwedCentavos
/** Runs `intrude` just before the nth batch from now: 1 is the read of the loan, 2 the write. */
function beforeBatch(n: number, intrude: () => Promise<unknown>) {
  const real = env.DB.batch.bind(env.DB)
  let calls = 0
  const spy = vi.spyOn(env.DB, 'batch').mockImplementation((async (statements: D1PreparedStatement[]) => {
    if (++calls === n) {
      spy.mockRestore()
      await intrude()
    }
    return real(statements)
  }) as typeof env.DB.batch)
}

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
  // E1 with penalty 5% and grace 3 days.
  loan = await makeLoan(l1)
})
afterEach(() => vi.restoreAllMocks())

describe('the worked examples', () => {
  it('E6 case A: paid on the last grace day, no penalty', async () => {
    const view = await payment('2026-02-18', '2,166.67')
    expect(view.instalments[0]!.state).toMatchObject({ penaltyCentavos: 0, status: 'paid' })
    expect(owed(view)).toBe(c('10,833.33') + c('108.33'))
  })

  it('E6 case C: part paid in grace, then the rest with the penalty', async () => {
    let view = await payment('2026-02-18', '1,000.00')
    expect(view.instalments[0]!.state).toMatchObject({ penaltyCentavos: c('58.33'), unpaidCentavos: c('1,225.00') })
    view = await payment('2026-02-19', '1,225.00')
    expect(view.instalments[0]!.state).toMatchObject({ unpaidCentavos: 0, status: 'paid' })
    expect(view.entries[1]!.allocation!.cash).toEqual([
      { number: 1, penaltyCentavos: c('58.33'), interestCentavos: 0, principalCentavos: c('1,166.67') },
    ])
  })

  it('E7: partial then advance leaves 7,000.00', async () => {
    clock = noon('2026-02-15')
    await payment('2026-02-10', '1,000.00')
    const view = await payment('2026-02-15', '5,000.00')
    expect(owed(view)).toBe(c('7,000.00'))
    expect(view.instalments.map((row) => row.state!.unpaidCentavos)).toEqual(
      ['0.00', '0.00', '500.01', '2,166.67', '2,166.67', '2,166.65'].map(c),
    )
  })

  it('E8: the rest paid early in full, and undone', async () => {
    await payment('2026-02-15', '2,166.67')
    const view = await payment('2026-03-25', '10,941.66')
    expect(view.figures).toMatchObject({ status: 'fully_paid', totalOwedCentavos: 0, nextDue: null })
    const { view: back, shown } = await undo(lastEntry(view))
    expect(shown).toMatchObject({
      cashCentavos: c('10,941.66'),
      before: { status: 'fully_paid', totalOwedCentavos: 0 },
      after: { status: 'active', totalOwedCentavos: c('10,941.66') },
    })
    expect(shown.allocation).toEqual(view.entries[1]!.allocation!.cash)
    expect(back.entries.at(-1)).toMatchObject({ type: 'reversal', date: '2026-03-25', reason: 'Undone by the lender.' })
  })

  it('E9: an earlier payment goes in by undoing the later one, and comes out the same way', async () => {
    clock = noon('2026-03-03')
    let view = await payment('2026-03-01', '2,275.00')
    expect(owed(view)).toBe(c('10,833.33'))
    await refused(payments(), pay('2026-02-16', '2,166.67'), 400, 'date_before_latest_payment')
    await undo(lastEntry(view))
    await payment('2026-02-16', '2,166.67')
    view = await payment('2026-03-01', '2,275.00')
    expect(owed(view)).toBe(c('8,558.33'))
    const [second, third] = [view.entries[2]!.id, view.entries[3]!.id]
    await refused(`${url(loan)}/entries/${second}/reverse`, {}, 409, 'not_latest_payment')
    await undo(third)
    await undo(second)
    view = await payment('2026-03-01', '2,275.00')
    expect(owed(view)).toBe(c('10,833.33'))
  })

  it('takes exactly what is owed, judged on the payment date', async () => {
    // On 18 Feb no penalty exists yet, so 13,000.00 is the most that can be paid on that day.
    expect(await refusal(previewPay(pay('2026-02-18', '13,000.01')))).toEqual([400, 'amount_above_owed'])
    expect(await refusal(previewPay(pay('2026-03-25', '13,216.67')))).toEqual([400, 'amount_above_owed'])
    const view = await payment('2026-02-18', '13,000.00')
    expect(view.figures).toMatchObject({ status: 'fully_paid', totalOwedCentavos: 0 })
  })
})

/** Every refused call: preview and write alike, and nothing written. */
async function refused(path: string, body: object, status: number, code: string) {
  const before = await everything()
  const preview = await post(`${path}/preview`, body)
  expect(await refusal(preview)).toEqual([status, code])
  const write = await post(path, { amountCentavos: 100, ...body, seq: await seqOf(), requestKey: key() })
  expect(await refusal(write)).toEqual([status, code])
  expect(await everything()).toBe(before)
}
const payments = () => `${url(loan)}/payments`
const undoes = (id: number | string) => `${url(loan)}/entries/${id}/reverse`

describe('mark as paid', () => {
  const row = async (date: string) => (await ok<PaymentPreviewResponse>(previewPay({ date }))).row

  it('takes what the oldest unpaid row owes on the chosen date', async () => {
    // In grace there is no penalty; after it there is.
    expect(await row('2026-02-18')).toEqual({
      number: 1,
      dueDate: '2026-02-15',
      unpaidCentavos: c('2,166.67'),
      unpaidPenaltyCentavos: 0,
    })
    expect(await row('2026-02-19')).toMatchObject({ unpaidCentavos: c('2,275.00'), unpaidPenaltyCentavos: c('108.33') })
    const view = await payment('2026-02-19')
    expect(view.instalments[0]!.state).toMatchObject({ unpaidCentavos: 0, status: 'paid' })
    expect(view.figures!.nextDue).toMatchObject({ number: 2 })
  })

  it('takes the rest of a part-paid row, and an extra amount goes to the next rows', async () => {
    await payment('2026-02-10', '1,000.00')
    expect(await row('2026-02-15')).toMatchObject({ number: 1, unpaidCentavos: c('1,166.67') })
    const view = await payment('2026-02-15', '2,000.00')
    expect(view.instalments.map((r) => r.state!.status).slice(0, 2)).toEqual(['paid', 'overdue'])
    expect(view.entries[1]!.allocation!.cash.map((s) => s.number)).toEqual([1, 2])
  })

  it('refuses as a typed amount does, and cannot be confirmed without the amount', async () => {
    expect(await refusal(previewPay({ date: '2026-03-26' }))).toEqual([400, 'date_in_future'])
    expect(await refusal(previewPay({ date: '2026-02-30' }))).toEqual([400, 'invalid_date'])
    await payment('2026-03-01', '100.00')
    expect(await refusal(previewPay({ date: '2026-02-28' }))).toEqual([400, 'date_before_latest_payment'])
    expect(await refusal(sendPay({ date: '2026-03-01' }))).toEqual([400, 'invalid_request'])
    await payment('2026-03-25', '13,116.66')
    expect(await refusal(previewPay({ date: '2026-03-25' }))).toEqual([409, 'nothing_owed'])
  })
})

describe('refusals', () => {
  it.each<[number, string, object]>([
    [400, 'invalid_date', pay('2026-02-30', '1.00')],
    [400, 'invalid_date', pay('today', '1.00')],
    [400, 'date_in_future', pay('2026-03-26', '1.00')],
    [400, 'date_before_release', pay('2026-01-14', '1.00')],
    [400, 'invalid_amount', pay('2026-03-25', '0.00')],
    [400, 'invalid_amount', { date: '2026-03-25', amountCentavos: -1 }],
    [400, 'invalid_amount', { date: '2026-03-25', amountCentavos: 100.5 }],
    [400, 'invalid_amount', { date: '2026-03-25', amountCentavos: 1e300 }],
    [400, 'amount_above_owed', { date: '2026-03-25', amountCentavos: Number.MAX_SAFE_INTEGER }],
    [400, 'invalid_request', { date: '2026-03-25', amountCentavos: '100' }],
    [400, 'invalid_request', { date: '2026-03-25', amountCentavos: null }],
    [400, 'invalid_request', { amountCentavos: 100 }],
  ])('payment: %i %s for %j', async (status, code, body) => {
    await refused(payments(), body, status, code)
  })

  it('a date before the latest payment, whatever the amount; the same day is taken', async () => {
    await payment('2026-03-01', '100.00')
    for (const amount of ['1.00', '0.00', '99,999.00']) {
      await refused(payments(), pay('2026-02-28', amount), 400, 'date_before_latest_payment')
    }
    await refused(payments(), pay('2026-01-14', '1.00'), 400, 'date_before_release')
    await payment('2026-03-01', '100.00')
  })

  it('an undone payment no longer holds the date back', async () => {
    const view = await payment('2026-03-01', '100.00')
    await undo(lastEntry(view))
    await payment('2026-02-01', '100.00')
  })

  it('there are no payoff routes', async () => {
    for (const path of ['payoff', 'payoff/preview']) {
      expect(await refusal(post(`${url(loan)}/${path}`, {}))).toEqual([404, 'not_found'])
    }
  })

  it('a fully paid loan takes nothing', async () => {
    await payment('2026-02-15', '13,000.00')
    await refused(payments(), pay('2026-02-10', '1.00'), 409, 'nothing_owed')
    await refused(payments(), pay('2026-03-25', '1.00'), 409, 'nothing_owed')
  })

  it('a cancelled loan takes nothing', async () => {
    const cancel = await makeEvent(l1, loan, { type: 'cancel', reason: 'x' })
    await refused(payments(), pay('2026-03-25', '1.00'), 409, 'loan_cancelled')
    await refused(undoes(cancel), {}, 409, 'loan_cancelled')
  })

  it('what cannot be undone', async () => {
    const first = lastEntry(await payment('2026-03-01', '100.00'))
    const paid = lastEntry(await payment('2026-03-01', '100.00'))
    await refused(undoes(first), {}, 409, 'not_latest_payment')
    const { view } = await undo(paid)
    await refused(undoes(paid), {}, 409, 'entry_already_reversed')
    await refused(undoes(lastEntry(view)), {}, 409, 'entry_not_reversible')

    // An entry of another loan, of another lender's loan, or of none, is not found.
    const sibling = await makeEvent(l1, await makeLoan(l1), {})
    const foreign = await makeEvent(l2, await makeLoan(l2), {})
    for (const id of [sibling, foreign, 999999]) await refused(undoes(id), {}, 404, 'not_found')
    for (const id of ['0', 'abc', '1.5']) {
      expect(await refusal(post(undoes(id), { seq: 3, requestKey: key() }))).toEqual([404, 'not_found'])
    }
  })

  it('a payoff left from before cannot be undone, and takes no payment', async () => {
    const paid = await makeEvent(l1, loan, { date: '2026-02-15', cash: c('2,166.67') })
    const off = await makeEvent(l1, loan, { type: 'payoff', date: '2026-03-25', cash: c('10,941.66') })
    await refused(undoes(off), {}, 409, 'entry_not_reversible')
    await refused(undoes(paid), {}, 409, 'not_latest_payment')
    await refused(payments(), pay('2026-03-25', '1.00'), 409, 'nothing_owed')
  })

  it('a confirmation without a readable seq or key', async () => {
    const good = pay('2026-03-25', '1.00')
    const before = await everything()
    for (const extra of [{ seq: -1 }, { seq: 0.5 }, { seq: '0' }, { seq: undefined }, { requestKey: 'short' }, { requestKey: 1 }]) {
      expect(await refusal(sendPay({ ...good, ...extra }))).toEqual([400, 'invalid_request'])
    }
    expect(await everything()).toBe(before)
  })

  it('a loan that cannot be calculated, and none of it is written', async () => {
    await makeEvent(l1, loan, { cash: c('99,999.00') })
    const before = await everything()
    for (const res of [previewPay(pay('2026-03-25', '1.00')), sendPay(pay('2026-03-25', '1.00')), previewPay({ date: '2026-03-25' })]) {
      expect(await refusal(res)).toEqual([500, 'internal_error'])
    }
    expect(await everything()).toBe(before)
    expect(JSON.stringify(logs)).not.toMatch(/Borrower|9999900/)
  })
})

describe('who may', () => {
  const calls = (entry: number): [string, object][] => [
    [`${url(loan)}/payments/preview`, pay('2026-03-25', '1.00')],
    [`${url(loan)}/payments`, { ...pay('2026-03-25', '1.00'), seq: 1, requestKey: 'other-key-1' }],
    [`${url(loan)}/entries/${entry}/reverse/preview`, {}],
    [`${url(loan)}/entries/${entry}/reverse`, { seq: 1, requestKey: 'other-key-3' }],
  ]

  it('another lender gets not found, a suspended lender is signed out', async () => {
    const entry = await makeEvent(l1, loan, {})
    const before = await everything()
    for (const [path, body] of calls(entry)) expect(await refusal(post(path, body, two))).toEqual([404, 'not_found'])
    await sql("UPDATE lenders SET status = 'suspended' WHERE id = ?", l1.id).run()
    for (const [path, body] of calls(entry)) expect(await refusal(post(path, body))).toEqual([401, 'unauthorized'])
    expect(await refusal(get('/api/lender/due'))).toEqual([401, 'unauthorized'])
    expect(await everything()).toBe(before)
  })

  it.each([
    ['suspension', () => sql("UPDATE lenders SET status = 'suspended' WHERE id = ?", l1.id).run()],
    ['the session ending', () => sql('DELETE FROM sessions WHERE account_id = ?', l1.accountId).run()],
  ])('writes nothing when %s comes during a write', async (_, intrude) => {
    const body = { ...pay('2026-03-25', '1.00'), seq: 0, requestKey: key() }
    beforeBatch(2, intrude)
    expect(await refusal(post(payments(), body))).toEqual([401, 'unauthorized'])
    expect([await count('loan_events'), await count('audit_log')]).toEqual([0, 0])
  })

  it('takes nothing computed from the request', async () => {
    await ok(
      sendPay({
        ...pay('2026-03-25', '1.00'),
        type: 'payoff',
        discountCentavos: 500,
        reason: 'x',
        lenderId: l2.id,
        createdBy: l2.accountId,
        allocation: [],
      }),
    )
    expect(await rows('SELECT lender_id, seq, type, cash_centavos, discount_centavos, reason, created_by FROM loan_events')).toEqual([
      { lender_id: l1.id, seq: 1, type: 'payment', cash_centavos: 100, discount_centavos: 0, reason: null, created_by: l1.accountId },
    ])
  })
})

describe('a changed loan', () => {
  it('answers 409 and writes nothing when an entry came after the preview', async () => {
    const shown = await ok<EntryPreviewResponse>(previewPay(pay('2026-03-25', '100.00')))
    await payment('2026-03-25', '100.00')
    const before = await everything()
    expect(await refusal(sendPay({ ...pay('2026-03-25', '100.00'), seq: shown.seq }))).toEqual([409, 'loan_changed'])
    expect(await refusal(sendPay({ ...pay('2026-03-25', '100.00'), seq: 7 }))).toEqual([409, 'loan_changed'])
    expect(await everything()).toBe(before)
  })

  it.each([1, 2])('when another entry lands just before batch %i of the write', async (batch) => {
    beforeBatch(batch, () => makeEvent(l1, loan, { date: '2026-03-25' }))
    const res = await post(payments(), { ...pay('2026-03-25', '13,216.66'), seq: 0, requestKey: key() })
    expect(await refusal(res)).toEqual([409, 'loan_changed'])
    expect(await count('loan_events')).toBe(1)
    expect(await count('audit_log')).toBe(0)
  })

  it('when the loan is cancelled just before the write', async () => {
    beforeBatch(2, () => makeEvent(l1, loan, { type: 'cancel', reason: 'x', date: '2026-03-25' }))
    const res = await post(payments(), { ...pay('2026-03-25', '1.00'), seq: 0, requestKey: key() })
    expect(await refusal(res)).toEqual([409, 'loan_changed'])
    expect(await rows('SELECT type FROM loan_events')).toEqual([{ type: 'cancel' }])
  })

  const race = async (calls: (() => Promise<Response>)[]) => {
    const answers = await Promise.all(calls.map((call) => call()))
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
    const view = await ok<LoanLedgerResponse>(get(url(loan)))
    expect(view.figures).not.toBeNull()
    return view
  }
  const at = (path: () => string, body: object, seq = 0) => async () => post(path(), { ...body, seq, requestKey: key() })
  const full = pay('2026-03-25', '13,216.66')

  it('two full payments at once: one lands', async () => {
    const view = await race([at(payments, full), at(payments, full)])
    expect(view.entries).toHaveLength(1)
    expect(view.figures!.totalOwedCentavos).toBe(0)
    expect(await count('audit_log')).toBe(1)
  })

  it('two undos, and an undo with a payment, at once: one lands', async () => {
    const paid = lastEntry(await payment('2026-03-25', '100.00'))
    let view = await race([at(() => undoes(paid), {}, 1), at(() => undoes(paid), {}, 1)])
    expect(view.entries).toHaveLength(2)
    const again = lastEntry(await payment('2026-03-25', '100.00'))
    view = await race([at(() => undoes(again), {}, 3), at(payments, pay('2026-03-25', '1.00'), 3)])
    expect(view.entries).toHaveLength(4)
  })

  it('a cancel and a payment at once leave one of the two', async () => {
    const answers = await Promise.all([
      post(`${url(loan)}/cancel`, { reason: 'x', requestKey: key() }),
      post(payments(), { ...full, seq: 0, requestKey: key() }),
    ])
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
    expect(await count('loan_events')).toBe(1)
  })

  it('refuses a seq that the database computes itself (the guard is a bound value)', async () => {
    const prepare = vi.spyOn(env.DB, 'prepare')
    await ok(sendPay(pay('2026-03-25', '1.00')))
    const insert = prepare.mock.calls.map(([query]) => query).find((query) => query.includes('INSERT INTO loan_events'))!
    expect(insert).not.toMatch(/max\(|seq\s*\+/i)
  })
})

describe('double submission', () => {
  const body = () => ({ ...pay('2026-03-25', '100.00'), seq: 0, requestKey: 'form-key-1' })

  it('at once, later, on a later day and after a reversal: one entry and the same answer', async () => {
    const both = await Promise.all([post(payments(), body()), post(payments(), body())])
    expect(both.map((r) => r.status)).toEqual([200, 200])
    const first = await ok<LoanLedgerResponse>(post(payments(), body()))
    clock = noon('2026-04-30')
    await ok(post(payments(), body()))
    await undo(lastEntry(first))
    await ok(post(payments(), body()))
    expect((await rows('SELECT type FROM loan_events ORDER BY seq')).map((r) => r.type)).toEqual(['payment', 'reversal'])
    expect(await count('audit_log')).toBe(2)
  })

  it.each([1, 2])('when the same confirmation lands just before batch %i', async (batch) => {
    beforeBatch(batch, async () => post(payments(), body()))
    await ok(post(payments(), body()))
    expect([await count('loan_events'), await count('audit_log')]).toEqual([1, 1])
  })

  it('the same for an undo', async () => {
    const view = await payment('2026-03-25', '1.00')
    const sent = { seq: 1, requestKey: 'form-key-3' }
    await ok(post(undoes(lastEntry(view)), sent))
    await ok(post(undoes(lastEntry(view)), sent))
    expect(await count('loan_events')).toBe(2)
    expect(await refusal(post(undoes(999), sent))).toEqual([409, 'request_key_conflict'])
    expect(await refusal(post(payments(), { ...body(), ...sent }))).toEqual([409, 'request_key_conflict'])
  })

  it('the same key with anything else is a conflict', async () => {
    await ok(post(payments(), body()))
    const other = await makeLoan(l1)
    const before = await everything()
    for (const res of [
      post(payments(), { ...body(), amountCentavos: 1 }),
      post(payments(), { ...body(), date: '2026-03-24' }),
      post(`${url(other)}/payments`, body()),
      post(undoes(1), { seq: 1, requestKey: 'form-key-1' }),
      post(`${url(loan)}/cancel`, { reason: 'x', requestKey: 'form-key-1' }),
    ]) {
      const answered = await res
      expect(answered.status).toBe(409)
      const { error } = (await answered.json()) as { error: { code: string; loanId: number } }
      expect([error.code, error.loanId]).toEqual(['request_key_conflict', loan])
    }
    expect(await everything()).toBe(before)
    // Keys are each lender's own.
    const theirs = await makeLoan(l2)
    await ok(post(`${url(theirs)}/payments`, body(), two))
  })
})

describe('the audit log', () => {
  it('keeps date, cash and target of each entry, and no reason or borrower', async () => {
    const view = await payment('2026-03-01', '100.00')
    await undo(lastEntry(view))
    const entries = await rows('SELECT id, created_by, created_at FROM loan_events ORDER BY seq')
    expect(entries.map((e) => [e.created_by, e.created_at])).toEqual(Array(2).fill([l1.accountId, clock]))
    const log = await rows('SELECT * FROM audit_log ORDER BY id')
    expect(log.map((r) => [r.action, r.record_type, r.record_id, r.lender_id, r.actor_account_id, r.old_values])).toEqual(
      ['payment.record', 'entry.reverse'].map((action, i) => [
        action,
        'loan_event',
        entries[i]!.id,
        l1.id,
        l1.accountId,
        null,
      ]),
    )
    expect(log.map((r) => JSON.parse(r.new_values as string))).toEqual([
      { date: '2026-03-01', cashCentavos: 10000, targetEntryId: null },
      { date: '2026-03-25', cashCentavos: 0, targetEntryId: entries[0]!.id },
    ])
    expect(JSON.stringify(log)).not.toMatch(/Undone|Borrower|0900|example\.com/)
  })

  it('is written with the entry or not at all', async () => {
    await sql("CREATE TRIGGER test_no_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'no'); END").run()
    expect(await refusal(sendPay(pay('2026-03-25', '1.00')))).toEqual([500, 'internal_error'])
    expect(await count('loan_events')).toBe(0)
  })
})

describe('the due list', () => {
  const due = (cookie = one) => ok<DueListResponse>(get('/api/lender/due', cookie))
  const brief = (list: DueListResponse) =>
    list.instalments.map((r) => [r.loanId, r.number, r.dueDate, r.status, r.unpaidCentavos, r.unpaidPenaltyCentavos])

  it('has what is due today and overdue, oldest first, on the Manila day', async () => {
    clock = noon('2026-02-14')
    expect((await due()).instalments).toEqual([])
    // Due today from Manila midnight (16:00 UTC the day before).
    clock = Date.parse('2026-02-14T16:00:00Z') / 1000
    expect(brief(await due())).toEqual([[loan, 1, '2026-02-15', 'due_today', c('2,166.67'), 0]])
    // Overdue in grace, with no penalty yet, then with it.
    clock = noon('2026-02-18')
    expect(brief(await due())).toEqual([[loan, 1, '2026-02-15', 'overdue', c('2,166.67'), 0]])
    clock = noon('2026-03-15')
    const list = await due()
    expect(brief(list)).toEqual([
      [loan, 1, '2026-02-15', 'overdue', c('2,275.00'), c('108.33')],
      [loan, 2, '2026-03-15', 'due_today', c('2,166.67'), 0],
    ])
    expect(list).toMatchObject({
      asOf: '2026-03-15',
      overdueCentavos: c('2,275.00'),
      dueTodayCentavos: c('2,166.67'),
      uncalculated: [],
    })
    expect(list.instalments[0]).toMatchObject({
      borrowerId: l1.borrowerId,
      borrowerName: 'Borrower',
      instalmentCount: 6,
      principalCentavos: c('10,000.00'),
      releaseDate: '2026-01-15',
    })
  })

  it('follows partial payments and undos, and leaves out paid, cancelled and other lenders', async () => {
    const cancelled = await makeLoan(l1)
    await makeEvent(l1, cancelled, { type: 'cancel', reason: 'x' })
    await makeLoan(l2)
    let view = await payment('2026-02-15', '2,166.67')
    expect(brief(await due())).toEqual([[loan, 2, '2026-03-15', 'overdue', c('2,275.00'), c('108.33')]])
    view = await payment('2026-03-25', '2,000.00')
    expect(brief(await due())).toEqual([[loan, 2, '2026-03-15', 'overdue', c('275.00'), 0]])
    await undo(lastEntry(view))
    expect((await due()).overdueCentavos).toBe(c('2,275.00'))
    expect((await due(two)).instalments.every((r) => r.borrowerId === l2.borrowerId)).toBe(true)
  })

  it('names a loan that cannot be calculated', async () => {
    const broken = await makeLoan(l1)
    await makeEvent(l1, broken, { cash: c('99,999.00') })
    const list = await due()
    expect(list.uncalculated).toEqual([{ loanId: broken, borrowerId: l1.borrowerId, borrowerName: 'Borrower' }])
    expect(new Set(list.instalments.map((r) => r.loanId))).toEqual(new Set([loan]))
  })

  it('agrees with the loan list and the borrower, and reads in one batch', async () => {
    for (let i = 0; i < 4; i++) await makeLoan(l1)
    await payment('2026-03-25', '500.00')
    const batch = vi.spyOn(env.DB, 'batch')
    const list = await due()
    expect(batch).toHaveBeenCalledTimes(1)
    const loans = await ok<{ loans: { figures: { overdueCentavos: number; totalOwedCentavos: number } }[] }>(
      post('/api/loans/search', {}),
    )
    const sum = (pick: (f: { overdueCentavos: number; totalOwedCentavos: number }) => number) =>
      loans.loans.reduce((total, l) => total + pick(l.figures), 0)
    expect(list.overdueCentavos).toBe(sum((f) => f.overdueCentavos))
    const borrower = await ok<{ totalOwedCentavos: number }>(get(`/api/borrowers/${l1.borrowerId}`))
    expect(borrower.totalOwedCentavos).toBe(sum((f) => f.totalOwedCentavos))
  })
})

describe('the seed', () => {
  it('has partial, advance, late, paid-in-full and undone entries that replay, and no payoff', async () => {
    const lender = await makeLender('DEMA23')
    await ready(lender.accountId)
    for (const name of ['Ana', 'Ben', 'Cora']) {
      await insert('borrowers', { lender_id: lender.id, name, mobile: '0900', request_key: `seed-DEMA23-${name}` }).run()
      const id = await scalar('SELECT max(id) FROM borrowers')
      await insert('accounts', accountRow('borrower', `${name}@example.com`, lender.id, id)).run()
    }
    await env.DB.batch(seedLoanStatements('2026-03-25', 'DEMA23').map((statement) => env.DB.prepare(statement)))
    const cookie = await sessionFor(lender.accountId)
    expect((await rows('SELECT DISTINCT type FROM loan_events ORDER BY type')).map((r) => r.type)).toEqual([
      'cancel',
      'payment',
      'reversal',
    ])
    const list = await ok<DueListResponse>(get('/api/lender/due', cookie))
    expect(list.uncalculated).toEqual([])
    expect(list.instalments.length).toBeGreaterThan(0)
  })
})
