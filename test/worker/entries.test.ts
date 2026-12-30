// Payments, payoffs, reversals and the lender's due list (docs/data-model.md, "Entries, as built").
// Figures are typed from the worked examples of docs/loan-rules.md; the clock is the test's own.
import { applyD1Migrations, env, reset } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seedLoanStatements } from '../../scripts/seed-loans.mjs'
import type {
  DueListResponse,
  EntryPreviewResponse,
  LoanLedgerResponse,
  PayoffPreviewResponse,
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
const off = (date: string, discount: string, reason = 'early payoff') => ({
  date,
  discountCentavos: c(discount),
  reason,
})

const url = (id: number) => `/api/loans/${id}`
const seqOf = (id = loan) => scalar('SELECT coalesce(max(seq), 0) FROM loan_events WHERE loan_id = ?', id)

const previewPay = (body: object, id = loan) => post(`${url(id)}/payments/preview`, body)
const previewOff = (body: object, id = loan) => post(`${url(id)}/payoff/preview`, body)
const previewReverse = (entry: number, body: object = { reason: 'wrong loan' }, id = loan) =>
  post(`${url(id)}/entries/${entry}/reverse/preview`, body)

/** A confirmation with the current seq and a fresh key, unless the body says otherwise. */
const confirm = async (body: object, id: number) => ({ seq: await seqOf(id), requestKey: key(), ...body })
const sendPay = async (body: object, id = loan) => post(`${url(id)}/payments`, await confirm(body, id))
const sendOff = async (body: object, id = loan) =>
  post(`${url(id)}/payoff`, await confirm(body, id))
const sendReverse = async (entry: number, body: object = {}, id = loan) =>
  post(`${url(id)}/entries/${entry}/reverse`, await confirm({ reason: 'wrong loan', ...body }, id))

const lastEntry = (view: LoanLedgerResponse) => view.entries.at(-1)!.id

/** Preview then confirm, as the screen does: what was shown is what is recorded. */
async function payment(date: string, amount: string) {
  const shown = await ok<EntryPreviewResponse>(previewPay(pay(date, amount)))
  const view = await ok<LoanLedgerResponse>(sendPay({ ...pay(date, amount), seq: shown.seq }))
  const entry = view.entries.at(-1)!
  expect([entry.date, entry.cashCentavos, entry.allocation]).toEqual([shown.date, shown.cashCentavos, shown.allocation])
  expect([view.figures!.status, view.figures!.totalOwedCentavos]).toEqual([
    shown.after.status,
    shown.after.totalOwedCentavos,
  ])
  return view
}
async function payoff(date: string, discount: string) {
  const shown = await ok<PayoffPreviewResponse>(previewOff(off(date, discount)))
  const view = await ok<LoanLedgerResponse>(
    sendOff({ ...off(date, discount), cashCentavos: shown.cashCentavos, seq: shown.seq }),
  )
  const entry = view.entries.at(-1)!
  expect([entry.cashCentavos, entry.discountCentavos, entry.allocation]).toEqual([
    shown.cashCentavos,
    shown.discountCentavos,
    shown.allocation,
  ])
  expect(view.figures!.totalOwedCentavos).toBe(shown.after.totalOwedCentavos)
  return { view, shown }
}
async function reverse(entry: number) {
  const shown = await ok<EntryPreviewResponse>(previewReverse(entry))
  const view = await ok<LoanLedgerResponse>(sendReverse(entry))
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

  it.each([
    ['2,000.00', '8,941.66'],
    ['2,700.00', '8,241.66'],
    ['10,941.66', '0.00'],
    ['0.00', '10,941.66'],
  ])('E8: payoff with a discount of %s takes %s in cash', async (discount, cash) => {
    await payment('2026-02-15', '2,166.67')
    const { view, shown } = await payoff('2026-03-25', discount)
    expect(shown).toMatchObject({
      owedCentavos: c('10,941.66'),
      cashCentavos: c(cash),
      before: { status: 'active', totalOwedCentavos: c('10,941.66') },
      after: { status: 'fully_paid', totalOwedCentavos: 0 },
    })
    expect(view.figures).toMatchObject({ status: 'fully_paid', totalOwedCentavos: 0, nextDue: null })
    // A reason is kept only with a discount.
    expect(view.entries[1]!.reason).toBe(c(discount) ? 'early payoff' : null)

    // Reversing the payoff voids its discount and brings the penalty and figures back.
    const { view: back, shown: undone } = await reverse(view.entries[1]!.id)
    expect(undone).toMatchObject({ cashCentavos: c(cash), discountCentavos: c(discount) })
    expect(undone.allocation).toEqual(shown.allocation)
    expect(back.figures).toMatchObject({ status: 'active', totalOwedCentavos: c('10,941.66') })
  })

  it('E9: a backdated payment, then its reversal', async () => {
    clock = noon('2026-03-03')
    await payment('2026-03-01', '2,275.00')
    let view = await payment('2026-02-16', '2,166.67')
    expect(owed(view)).toBe(c('8,558.33'))
    view = (await reverse(lastEntry(view))).view
    expect(owed(view)).toBe(c('10,833.33'))
    expect(view.entries.at(-1)).toMatchObject({ type: 'reversal', date: '2026-03-03', reason: 'wrong loan' })
  })

  it.each([
    // The sheet's variant: the later payment paid everything, so the loan owes nothing today.
    ['13,108.33', 'nothing_owed'],
    // One centavo short of everything: without the penalty that payment has nowhere to go.
    ['13,108.32', 'would_leave_excess'],
  ])('E9 refused: after a payment of %s, the backdated one answers %s', async (first, code) => {
    clock = noon('2026-03-03')
    await payment('2026-03-01', first)
    await refused(`${url(loan)}/payments`, pay('2026-02-16', '2,166.67'), 409, code)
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
  const write = await post(path, { cashCentavos: 0, ...body, seq: await seqOf(), requestKey: key() })
  expect(await refusal(write)).toEqual([status, code])
  expect(await everything()).toBe(before)
}
const payments = () => `${url(loan)}/payments`
const payoffs = () => `${url(loan)}/payoff`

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

  it.each<[number, string, object]>([
    [400, 'invalid_date', off('2026-02-30', '0.00')],
    [400, 'date_in_future', off('2026-03-26', '0.00')],
    [400, 'date_before_release', off('2026-01-14', '0.00')],
    [400, 'invalid_amount', { ...off('2026-03-25', '0.00'), discountCentavos: -1 }],
    [400, 'invalid_amount', { ...off('2026-03-25', '0.00'), discountCentavos: 0.5 }],
    [400, 'discount_above_owed', off('2026-03-25', '13,216.67')],
    [400, 'invalid_reason', off('2026-03-25', '1.00', '  ')],
    [400, 'invalid_reason', off('2026-03-25', '1.00', 'x'.repeat(501))],
    [400, 'invalid_reason', off('2026-03-25', '1.00', 'a\u202eb')],
    [400, 'invalid_reason', { date: '2026-03-25', discountCentavos: 100 }],
    [400, 'invalid_request', { date: '2026-03-25', discountCentavos: 100, reason: 5 }],
    [400, 'invalid_request', { date: '2026-03-25' }],
  ])('payoff: %i %s for %j', async (status, code, body) => {
    await refused(payoffs(), body, status, code)
  })

  it('a payoff before the latest payment, and anything after a payoff', async () => {
    const paid = lastEntry(await payment('2026-03-01', '100.00'))
    await refused(payoffs(), off('2026-02-28', '0.00'), 409, 'payoff_before_payment')
    const { view } = await payoff('2026-03-01', '0.00')
    await refused(payments(), pay('2026-02-01', '1.00'), 409, 'loan_has_payoff')
    await refused(payments(), pay('2026-03-25', '1.00'), 409, 'loan_has_payoff')
    await refused(payoffs(), off('2026-03-25', '0.00'), 409, 'loan_has_payoff')
    await refused(`${url(loan)}/entries/${paid}/reverse`, { reason: 'x' }, 409, 'loan_has_payoff')
    expect(view.figures!.status).toBe('fully_paid')
  })

  it('a fully paid loan takes nothing', async () => {
    await payment('2026-02-15', '13,000.00')
    await refused(payments(), pay('2026-02-10', '1.00'), 409, 'nothing_owed')
    await refused(payoffs(), off('2026-03-25', '0.00'), 409, 'nothing_owed')
  })

  it('a cancelled loan takes nothing', async () => {
    const cancel = await makeEvent(l1, loan, { type: 'cancel', reason: 'x' })
    await refused(payments(), pay('2026-03-25', '1.00'), 409, 'loan_cancelled')
    await refused(payoffs(), off('2026-03-25', '0.00'), 409, 'loan_cancelled')
    await refused(`${url(loan)}/entries/${cancel}/reverse`, { reason: 'x' }, 409, 'loan_cancelled')
  })

  it('what cannot be reversed', async () => {
    const paid = lastEntry(await payment('2026-03-01', '100.00'))
    const reverses = (id: number) => `${url(loan)}/entries/${id}/reverse`
    for (const reason of ['  ', 'x'.repeat(501), 'a\u0000b']) {
      await refused(reverses(paid), { reason }, 400, 'invalid_reason')
    }
    await refused(reverses(paid), {}, 400, 'invalid_request')
    const { view } = await reverse(paid)
    await refused(reverses(paid), { reason: 'x' }, 409, 'entry_already_reversed')
    await refused(reverses(lastEntry(view)), { reason: 'x' }, 409, 'entry_not_reversible')

    // An entry of another loan, of another lender's loan, or of none, is not found.
    const sibling = await makeEvent(l1, await makeLoan(l1), {})
    const foreign = await makeEvent(l2, await makeLoan(l2), {})
    for (const id of [sibling, foreign, 999999]) await refused(reverses(id), { reason: 'x' }, 404, 'not_found')
    for (const id of ['0', 'abc', '1.5']) {
      expect(await refusal(post(`${url(loan)}/entries/${id}/reverse`, { reason: 'x', seq: 2, requestKey: key() }))).toEqual(
        [404, 'not_found'],
      )
    }
  })

  it('a confirmation without a readable seq, key or cash', async () => {
    const good = pay('2026-03-25', '1.00')
    const before = await everything()
    for (const extra of [{ seq: -1 }, { seq: 0.5 }, { seq: '0' }, { seq: undefined }, { requestKey: 'short' }, { requestKey: 1 }]) {
      expect(await refusal(sendPay({ ...good, ...extra }))).toEqual([400, 'invalid_request'])
    }
    expect(await refusal(post(payoffs(), { ...off('2026-03-25', '0.00'), seq: 0, requestKey: key() }))).toEqual([
      400,
      'invalid_request',
    ])
    expect(await everything()).toBe(before)
  })

  it('a loan that cannot be calculated, and none of it is written', async () => {
    await makeEvent(l1, loan, { cash: c('99,999.00') })
    const before = await everything()
    for (const res of [previewPay(pay('2026-03-25', '1.00')), sendPay(pay('2026-03-25', '1.00')), previewOff(off('2026-03-25', '0.00'))]) {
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
    [`${url(loan)}/payoff/preview`, off('2026-03-25', '0.00')],
    [`${url(loan)}/payoff`, { ...off('2026-03-25', '0.00'), cashCentavos: 1, seq: 1, requestKey: 'other-key-2' }],
    [`${url(loan)}/entries/${entry}/reverse/preview`, { reason: 'x' }],
    [`${url(loan)}/entries/${entry}/reverse`, { reason: 'x', seq: 1, requestKey: 'other-key-3' }],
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

  it('answers 409 when the payoff cash is no longer what was shown', async () => {
    const shown = await ok<PayoffPreviewResponse>(previewOff(off('2026-03-25', '0.00')))
    expect(await refusal(sendOff({ ...off('2026-03-25', '0.00'), cashCentavos: shown.cashCentavos - 1 }))).toEqual([
      409,
      'loan_changed',
    ])
    expect(await count('loan_events')).toBe(0)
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
  const fullOff = { ...off('2026-03-25', '0.00'), cashCentavos: c('13,216.66') }

  it.each([
    ['two full payments', at(payments, full), at(payments, full)],
    ['a payment and a payoff', at(payments, full), at(payoffs, fullOff)],
    ['two payoffs', at(payoffs, fullOff), at(payoffs, fullOff)],
  ])('%s at once: one lands', async (_, first, second) => {
    const view = await race([first, second])
    expect(view.entries).toHaveLength(1)
    expect(view.figures!.totalOwedCentavos).toBe(0)
    expect(await count('audit_log')).toBe(1)
  })

  it('two reversals, and a reversal with a payment, at once: one lands', async () => {
    const paid = lastEntry(await payment('2026-03-25', '100.00'))
    const reverses = () => `${url(loan)}/entries/${paid}/reverse`
    let view = await race([at(reverses, { reason: 'x' }, 1), at(reverses, { reason: 'x' }, 1)])
    expect(view.entries).toHaveLength(2)
    const again = lastEntry(await payment('2026-03-25', '100.00'))
    view = await race([
      at(() => `${url(loan)}/entries/${again}/reverse`, { reason: 'x' }, 3),
      at(payments, pay('2026-03-25', '1.00'), 3),
    ])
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
    await reverse(lastEntry(first))
    await ok(post(payments(), body()))
    expect((await rows('SELECT type FROM loan_events ORDER BY seq')).map((r) => r.type)).toEqual(['payment', 'reversal'])
    expect(await count('audit_log')).toBe(2)
  })

  it.each([1, 2])('when the same confirmation lands just before batch %i', async (batch) => {
    beforeBatch(batch, async () => post(payments(), body()))
    await ok(post(payments(), body()))
    expect([await count('loan_events'), await count('audit_log')]).toEqual([1, 1])
  })

  it('the same for a payoff and a reversal', async () => {
    const payoffBody = { ...off('2026-03-25', '1.00'), cashCentavos: c('13,215.66'), seq: 0, requestKey: 'form-key-2' }
    const view = await ok<LoanLedgerResponse>(post(payoffs(), payoffBody))
    await ok(post(payoffs(), payoffBody))
    const reversal = { reason: ' wrong loan ', seq: 1, requestKey: 'form-key-3' }
    const path = `${url(loan)}/entries/${lastEntry(view)}/reverse`
    await ok(post(path, reversal))
    await ok(post(path, reversal))
    expect(await count('loan_events')).toBe(2)
    for (const changed of [{ reason: 'another' }, { cashCentavos: 1 }, { discountCentavos: 2 }]) {
      expect(await refusal(post(payoffs(), { ...payoffBody, ...changed }))).toEqual([409, 'request_key_conflict'])
    }
    expect(await refusal(post(path, { ...reversal, reason: 'other' }))).toEqual([409, 'request_key_conflict'])
  })

  it('the same key with anything else is a conflict', async () => {
    await ok(post(payments(), body()))
    const other = await makeLoan(l1)
    const before = await everything()
    for (const res of [
      post(payments(), { ...body(), amountCentavos: 1 }),
      post(payments(), { ...body(), date: '2026-03-24' }),
      post(`${url(other)}/payments`, body()),
      post(payoffs(), { ...off('2026-03-25', '0.00'), cashCentavos: 1, seq: 1, requestKey: 'form-key-1' }),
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
  it('keeps date, cash, discount and target of each entry, and no reason or borrower', async () => {
    await payment('2026-03-01', '100.00')
    const { view } = await payoff('2026-03-25', '5.00')
    await reverse(lastEntry(view))
    const entries = await rows('SELECT id, cash_centavos FROM loan_events ORDER BY seq')
    const log = await rows('SELECT * FROM audit_log ORDER BY id')
    expect(log.map((r) => [r.action, r.record_type, r.record_id, r.lender_id, r.actor_account_id, r.old_values])).toEqual(
      ['payment.record', 'payoff.record', 'entry.reverse'].map((action, i) => [
        action,
        'loan_event',
        entries[i]!.id,
        l1.id,
        l1.accountId,
        null,
      ]),
    )
    expect(log.map((r) => JSON.parse(r.new_values as string))).toEqual([
      { date: '2026-03-01', cashCentavos: 10000, discountCentavos: 0, targetEntryId: null },
      { date: '2026-03-25', cashCentavos: entries[1]!.cash_centavos, discountCentavos: 500, targetEntryId: null },
      { date: '2026-03-25', cashCentavos: 0, discountCentavos: 0, targetEntryId: entries[1]!.id },
    ])
    expect(JSON.stringify(log)).not.toMatch(/early payoff|wrong loan|Borrower|0900|example\.com/)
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
    expect(list.instalments[0]).toMatchObject({ borrowerId: l1.borrowerId, borrowerName: 'Borrower', instalmentCount: 6 })
  })

  it('follows partial payments and reversals, and leaves out paid, cancelled and other lenders', async () => {
    const cancelled = await makeLoan(l1)
    await makeEvent(l1, cancelled, { type: 'cancel', reason: 'x' })
    await makeLoan(l2)
    let view = await payment('2026-02-15', '2,166.67')
    expect(brief(await due())).toEqual([[loan, 2, '2026-03-15', 'overdue', c('2,275.00'), c('108.33')]])
    view = await payment('2026-03-25', '2,000.00')
    expect(brief(await due())).toEqual([[loan, 2, '2026-03-15', 'overdue', c('275.00'), 0]])
    await reverse(lastEntry(view))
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
  it('has partial, advance, late, discounted payoff and reversal entries that replay', async () => {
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
      'payoff',
      'reversal',
    ])
    const list = await ok<DueListResponse>(get('/api/lender/due', cookie))
    expect(list.uncalculated).toEqual([])
    expect(list.instalments.length).toBeGreaterThan(0)
  })
})
