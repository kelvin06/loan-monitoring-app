// A lender's loan defaults (docs/data-model.md, "Lender settings, as built").
import { applyD1Migrations, env, reset } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LenderSettings, SettingFee } from '../../src/shared/api'
import { createApp } from '../../src/worker/app'
import { sha256Hex } from '../../src/worker/credentials.mjs'
import { readSettings, writeSettings, type Ctx } from '../../src/worker/data'
import { accountRow, insert, key, makeLender, makeLoan, scalar, sql, type Lender } from './seed'

const origin = 'http://app.test'
const NOW = 1_770_000_000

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
  path?: string
}

function call(options: Call = {}) {
  const method = options.method ?? (options.body !== undefined || options.rawBody !== undefined ? 'POST' : 'GET')
  const headers: Record<string, string> = {}
  if (method !== 'GET' && options.origin !== null) headers.Origin = options.origin ?? origin
  if (options.cookie) headers.Cookie = options.cookie
  const body = options.body !== undefined ? JSON.stringify(options.body) : options.rawBody
  if (body !== undefined) headers['Content-Type'] = options.type ?? 'application/json'
  return app.request(`${origin}${options.path ?? '/api/settings'}`, { method, headers, body }, env)
}

const fixed = (name: string, amountCentavos = 15000): SettingFee => ({ name, kind: 'fixed', amountCentavos })
const percent = (name: string, percentBp = 250): SettingFee => ({ name, kind: 'percent', percentBp })
const base: LenderSettings = {
  method: 'flat',
  rateBp: 500,
  penaltyBp: 500,
  graceDays: 3,
  fees: [percent('Processing fee'), fixed('Document fee')],
}

const save = (changes: object = {}, cookie = one) => call({ body: { ...base, ...changes }, cookie })

async function saved(changes: object = {}, cookie = one) {
  const res = await save(changes, cookie)
  expect(res.status).toBe(200)
  return ((await res.json()) as { settings: LenderSettings }).settings
}

async function read(cookie = one) {
  const res = await call({ cookie })
  expect(res.status).toBe(200)
  return ((await res.json()) as { settings: LenderSettings | null }).settings
}

async function refusal(res: Response | Promise<Response>) {
  const answered = await res
  return [answered.status, ((await answered.json()) as { error?: { code: string } }).error?.code]
}

/** A session stored directly; sign-in has its own tests. */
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

/** Ends the temporary password of an account, as a password change would. */
const ready = (accountId: number) =>
  sql(
    'UPDATE accounts SET password_hash = ?, must_change_password = 0, temp_expires_at = NULL WHERE id = ?',
    'c'.repeat(64),
    accountId,
  ).run()

const rows = async (query: string) => (await sql(query).all<Record<string, unknown>>()).results
const audit = () =>
  rows(`SELECT actor_account_id, action, lender_id, record_type, record_id, old_values, new_values
        FROM audit_log ORDER BY id`)
const head = () => rows('SELECT * FROM lender_settings ORDER BY lender_id')
const feeRows = () => rows('SELECT * FROM lender_setting_fees ORDER BY lender_id, position')
const everything = async () => JSON.stringify([await head(), await feeRows(), await audit()])
const json = (text: unknown) => (text === null ? null : (JSON.parse(text as string) as unknown))
const auditValues = async () => (await audit()).map((row) => [json(row.old_values), json(row.new_values)])

beforeEach(async () => {
  await reset()
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
  clock = NOW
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

describe('reading and saving', () => {
  it('answers null before the first save, writing nothing', async () => {
    const res = await call({ cookie: one })
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(await res.json()).toEqual({ settings: null })
    expect(await everything()).toBe('[[],[],[]]')
  })

  it('saves, and reads back the same values with the fees in order', async () => {
    expect(await saved()).toEqual(base)
    expect(await read()).toEqual(base)
    expect((await feeRows()).map((f) => [f.position, f.name, f.kind, f.amount_centavos, f.percent_bp])).toEqual([
      [1, 'Processing fee', 'percent', null, 250],
      [2, 'Document fee', 'fixed', 15000, null],
    ])
    expect(await head()).toMatchObject([{ lender_id: l1.id, updated_at: NOW }])
  })

  it('replaces the fees with exactly the ones sent', async () => {
    for (const fees of [[fixed('A'), fixed('B'), fixed('C')], [percent('C')], []]) {
      await saved({ fees })
      expect((await read())!.fees).toEqual(fees)
      expect((await feeRows()).map((f) => f.position)).toEqual(fees.map((_, i) => i + 1))
    }
  })

  it('keeps each lender to its own, ignoring ids in the body and query', async () => {
    await saved()
    const before = await everything()
    expect(await read(two)).toBeNull()
    const res = await call({
      cookie: two,
      path: `/api/settings?lenderId=${l1.id}`,
      body: { ...base, rateBp: 100, lenderId: l1.id, lender_id: l1.id },
    })
    expect(res.status).toBe(200)
    expect((await read(two))!.rateBp).toBe(100)
    expect(await read()).toEqual(base)
    expect((await audit())[1]).toMatchObject({ lender_id: l2.id, record_id: l2.id })
    await sql('DELETE FROM lender_setting_fees WHERE lender_id = ?', l2.id).run()
    expect(JSON.stringify((await feeRows()).filter((f) => f.lender_id === l1.id))).toBe(
      JSON.stringify(JSON.parse(before)[1]),
    )
  })

  it('never changes a saved loan', async () => {
    await makeLoan(l1)
    const loans = async () =>
      JSON.stringify(
        await Promise.all(['loans', 'loan_fees', 'instalments', 'loan_events'].map((t) => rows(`SELECT * FROM ${t}`))),
      )
    const before = await loans()
    await saved({ rateBp: 1, penaltyBp: 1, graceDays: 1, fees: [fixed('Document fee', 1)] })
    await saved({ fees: [] })
    expect(await loans()).toBe(before)
  })
})

describe('the audit row', () => {
  const entry = { action: 'settings.save', record_type: 'settings' }

  it('records the full old and new values, old null the first time', async () => {
    await saved()
    await saved({ rateBp: 300, fees: [fixed('Stamp', 1)] })
    expect(await audit()).toMatchObject([
      { ...entry, actor_account_id: l1.accountId, lender_id: l1.id, record_id: l1.id },
      { ...entry, actor_account_id: l1.accountId, lender_id: l1.id, record_id: l1.id },
    ])
    expect(await auditValues()).toEqual([
      [null, base],
      [base, { ...base, rateBp: 300, fees: [fixed('Stamp', 1)] }],
    ])
  })

  it('is not written for an unchanged save, which keeps updated_at', async () => {
    const fees = [fixed('Say "hi" \\ / \u{1F600} Ñ'), percent('Other')]
    await saved({ fees })
    const before = await everything()
    clock += 60
    await saved({ fees })
    await saved({ fees: fees.map((f) => ({ ...f, name: `  ${f.name} ` })), extra: 'ignored' })
    expect(await everything()).toBe(before)
  })

  it('is not written for an unchanged save without fees', async () => {
    await saved({ fees: [] })
    const before = await everything()
    clock += 60
    await saved({ fees: [] })
    expect(await everything()).toBe(before)
  })

  it.each([
    ['method', { method: 'diminishing' }],
    ['rate', { rateBp: 501 }],
    ['penalty', { penaltyBp: 501 }],
    ['grace days', { graceDays: 4 }],
    ['fee order', { fees: [...base.fees].reverse() }],
    ['name case', { fees: [percent('PROCESSING FEE'), fixed('Document fee')] }],
    ['fee kind', { fees: [fixed('Processing fee', 250), fixed('Document fee')] }],
    ['fee value', { fees: [percent('Processing fee'), fixed('Document fee', 15001)] }],
    ['fee count', { fees: [percent('Processing fee')] }],
  ])('is written, and updated_at moves, when only the %s changes', async (_, changes) => {
    await saved()
    clock += 60
    await saved(changes)
    expect(await read()).toEqual({ ...base, ...changes })
    expect(await audit()).toHaveLength(2)
    expect(await head()).toMatchObject([{ updated_at: NOW + 60 }])
  })

  it('is written once when the same form is sent twice at once, first save and later', async () => {
    for (const [changes, count] of [
      [{}, 1],
      [{ graceDays: 5 }, 2],
    ] as const) {
      const answers = await Promise.all([save(changes), save(changes)])
      expect(answers.map((r) => r.status)).toEqual([200, 200])
      expect(await audit()).toHaveLength(count)
    }
    expect(await feeRows()).toHaveLength(2)
  })

  it('chains old to new when two different saves arrive at once', async () => {
    await saved()
    const a = { ...base, rateBp: 100, fees: [fixed('A')] }
    const b = { ...base, rateBp: 200, fees: [fixed('B1'), fixed('B2')] }
    const answers = await Promise.all([save(a), save(b)])
    expect(answers.map((r) => r.status)).toEqual([200, 200])
    const values = await auditValues()
    expect(values).toHaveLength(3)
    expect(values[2]![0]).toEqual(values[1]![1])
    const stored = await read()
    expect(stored).toEqual(values[2]![1])
    expect([a, b]).toContainEqual(stored)
  })
})

describe('refusals', () => {
  async function refused(changes: object, error: string) {
    const before = await everything()
    expect(await refusal(save(changes))).toEqual([400, error])
    expect(await everything()).toBe(before)
  }

  it.each([
    ['rateBp', 0],
    ['rateBp', 2000],
    ['penaltyBp', 0],
    ['penaltyBp', 2500],
    ['graceDays', 0],
    ['graceDays', 30],
  ])('takes %s %d', async (field, value) => {
    expect(await saved({ [field]: value })).toMatchObject({ [field]: value })
  })

  it.each([
    ['rateBp', -1, 'invalid_rate'],
    ['rateBp', 2001, 'invalid_rate'],
    ['rateBp', 1.5, 'invalid_rate'],
    ['rateBp', 2 ** 53, 'invalid_rate'],
    ['penaltyBp', -1, 'invalid_penalty'],
    ['penaltyBp', 2501, 'invalid_penalty'],
    ['penaltyBp', 0.001, 'invalid_penalty'],
    ['graceDays', -1, 'invalid_grace_days'],
    ['graceDays', 31, 'invalid_grace_days'],
    ['graceDays', 2.5, 'invalid_grace_days'],
    ['method', 'simple', 'invalid_method'],
    ['method', '', 'invalid_method'],
    ['rateBp', '500', 'invalid_request'],
    ['rateBp', null, 'invalid_request'],
    ['rateBp', undefined, 'invalid_request'],
    ['penaltyBp', undefined, 'invalid_request'],
    ['graceDays', true, 'invalid_request'],
    ['method', undefined, 'invalid_request'],
    ['fees', undefined, 'invalid_request'],
    ['fees', {}, 'invalid_request'],
    ['fees', [null], 'invalid_request'],
    ['fees', ['fee'], 'invalid_request'],
    ['fees', [[]], 'invalid_request'],
    ['fees', [{ name: 'A', kind: 'other', amountCentavos: 1 }], 'invalid_request'],
    ['fees', [{ name: 'A', kind: 'fixed' }], 'invalid_request'],
    ['fees', [{ name: 'A', kind: 'fixed', amountCentavos: '1' }], 'invalid_request'],
    ['fees', [{ name: 1, kind: 'fixed', amountCentavos: 1 }], 'invalid_request'],
    ['fees', [{ name: 'A', kind: 'fixed', amountCentavos: 1, percentBp: 1 }], 'invalid_request'],
    ['fees', [{ name: 'A', kind: 'percent', percentBp: 1, amountCentavos: null }], 'invalid_request'],
  ])('refuses %s %j', async (field, value, error) => {
    await saved()
    await refused({ [field]: value }, error)
  })

  it('refuses a number too large to read', async () => {
    const res = call({ cookie: one, rawBody: JSON.stringify(base).replace('"rateBp":500', '"rateBp":1e309') })
    expect(await refusal(res)).toEqual([400, 'invalid_rate'])
    expect(await everything()).toBe('[[],[],[]]')
  })

  it('takes 0 and 10 fees and refuses 11', async () => {
    const fees = Array.from({ length: 11 }, (_, i) => fixed(`Fee ${i}`))
    expect((await saved({ fees: [] })).fees).toEqual([])
    expect((await saved({ fees: fees.slice(0, 10) })).fees).toHaveLength(10)
    await refused({ fees }, 'too_many_fees')
  })

  it('takes fee values at the edges only, never rounding, and says which fee', async () => {
    const edges = [fixed('a', 1), fixed('b', 99_999_999), percent('c', 1), percent('d', 10_000)]
    expect((await saved({ fees: edges })).fees).toEqual(edges)
    for (const value of [0, -1, 100_000_000, 1.5]) await refused({ fees: [fixed('a', value)] }, 'invalid_fee_amount')
    for (const value of [0, -1, 10_001, 0.5]) await refused({ fees: [percent('a', value)] }, 'invalid_fee_percent')
    // A valid head and a bad last fee save nothing at all.
    const res = await save({ rateBp: 1, fees: [fixed('a'), percent('b', 0)] })
    expect(await res.json()).toEqual({
      error: {
        code: 'invalid_fee_percent',
        message: 'Fee 2: enter a percent from 0.01% to 100%, with at most two decimals.',
      },
    })
    expect((await read())!.rateBp).toBe(500)
  })

  it.each([
    '',
    '   ',
    '\u200B',
    '\u3164\u2800',
    'x'.repeat(61),
    'a\tb',
    'a\nb',
    'a\u0000b',
    'a\u0085b',
    'a\u2028b',
    'a\u2029b',
    'a\u202Eb',
    'a\u200Fb',
    'a\uD800b',
    '\uDC00',
  ])('refuses the fee name %j', async (name) => {
    await refused({ fees: [fixed(name)] }, 'invalid_fee_name')
  })

  it('takes fee names of 1 to 60 code points, trimmed', async () => {
    const names = ['x', 'y'.repeat(60), '\u{1F600}'.repeat(60), '\u{1F468}\u200D\u{1F469}']
    const fees = (await saved({ fees: names.map((name) => fixed(`  ${name}\t`)) })).fees
    expect(fees.map((f) => f.name)).toEqual(names)
  })

  it.each([
    ['Fee', ' fee '],
    ['Ñ', 'ñ'],
    ['Straße', 'STRASSE'],
    ['Fee', 'Fee\u200B'],
    ['Fee', '\u200B Fee'],
    ['Caf\u00E9', 'Cafe\u0301'],
    ['Cafe\u200B\u0301', 'CAF\u00C9'],
    ['Doc fee', 'Doc  fee'],
    ['Doc fee', 'Doc\u00A0\u3000fee'],
    ['Doc fee', 'Doc\u2800fee'],
    ['Doc fee', 'Doc \u200B fee'],
  ])('refuses the names %j and %j together', async (first, second) => {
    await refused({ fees: [fixed(first), percent(second)] }, 'duplicate_fee_name')
  })

  it('keeps a name as typed, whatever it is compared as', async () => {
    const names = ['Doc  fee', 'Cafe\u0301\u200B', 'Docfee']
    expect((await saved({ fees: names.map((name) => fixed(name)) })).fees.map((f) => f.name)).toEqual(names)
  })

  it('refuses bodies that are not a JSON object, or too large', async () => {
    const good = JSON.stringify(base)
    for (const options of [
      { rawBody: 'not json' },
      { rawBody: '[]' },
      { rawBody: 'null' },
      { rawBody: good, type: 'text/plain' },
      { method: 'POST' },
    ]) {
      expect(await refusal(call({ cookie: one, ...options }))).toEqual([400, 'invalid_request'])
    }
    const large = call({ cookie: one, body: { ...base, extra: 'x'.repeat(8 * 1024) } })
    expect(await refusal(large)).toEqual([413, 'payload_too_large'])
    expect(await everything()).toBe('[[],[],[]]')
  })

  it('refuses a foreign or missing Origin and other methods', async () => {
    for (const from of [null, 'http://evil.test']) {
      expect(await refusal(call({ cookie: one, body: base, origin: from }))).toEqual([403, 'forbidden_origin'])
    }
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      const res = await call({ cookie: one, method })
      expect(res.headers.get('Allow')).toBe('GET, HEAD, POST')
      expect(await refusal(res)).toEqual([405, 'method_not_allowed'])
    }
    expect(await everything()).toBe('[[],[],[]]')
  })

  it('refuses the admin, borrowers, signed out and a temporary password, writing nothing', async () => {
    await saved()
    await insert('accounts', accountRow('admin', 'admin@example.com', null)).run()
    await ready(l1.borrowerAccountId)
    const third = await makeLender('THRD23')
    const callers = [
      [await sessionFor(await scalar("SELECT id FROM accounts WHERE role = 'admin'")), 403, 'forbidden'],
      [await sessionFor(l1.borrowerAccountId), 403, 'forbidden'],
      [undefined, 401, 'unauthorized'],
      [await sessionFor(third.accountId), 403, 'password_change_required'],
    ] as const
    const before = await everything()
    for (const [cookie, status, error] of callers) {
      expect(await refusal(call({ cookie }))).toEqual([status, error])
      expect(await refusal(call({ cookie, body: { ...base, rateBp: 1 } }))).toEqual([status, error])
    }
    expect(await everything()).toBe(before)
  })

  it('refuses a suspended lender with its old session', async () => {
    await saved()
    await sql("UPDATE lenders SET status = 'suspended' WHERE id = ?", l1.id).run()
    const before = await everything()
    expect(await refusal(call({ cookie: one }))).toEqual([401, 'unauthorized'])
    expect(await refusal(save({ rateBp: 1 }))).toEqual([401, 'unauthorized'])
    expect(await everything()).toBe(before)
  })

  it.each([
    ['a change', true, { rateBp: 1, fees: [fixed('New')] }],
    ['no change', true, {}],
    ['a first save', false, {}],
    ['a first save without fees', false, { fees: [] }],
  ] as const)('writes nothing when the lender is suspended while %s is on its way', async (_, before, changes) => {
    if (before) await saved()
    const stored = await everything()
    const real = env.DB.batch.bind(env.DB)
    vi.spyOn(env.DB, 'batch').mockImplementationOnce(async (statements) => {
      await sql("UPDATE lenders SET status = 'suspended' WHERE id = ?", l1.id).run()
      return real(statements)
    })
    expect(await refusal(save(changes))).toEqual([401, 'unauthorized'])
    expect(await everything()).toBe(stored)
  })

  it.each([
    ['lender_settings', 'UPDATE'],
    ['lender_setting_fees', 'INSERT'],
    ['audit_log', 'INSERT'],
  ])('leaves the old settings when the %s %s fails, and logs no values', async (table, verb) => {
    await saved()
    const before = await everything()
    await sql(`CREATE TRIGGER test_fail BEFORE ${verb} ON ${table} BEGIN SELECT RAISE(ABORT, 'test'); END`).run()
    const res = await save({ rateBp: 1, fees: [fixed('Secret name')] })
    expect(res.status).toBe(500)
    expect(await everything()).toBe(before)
    const seen = JSON.stringify([await res.text(), logs.map((line) => line.map(String))])
    expect(seen).not.toContain('Secret name')
  })

  it('has no data function for another role', async () => {
    const admin: Ctx = { accountId: 1, role: 'admin', lenderId: null, borrowerId: null, mustChangePassword: false }
    const borrower: Ctx = { ...admin, role: 'borrower', lenderId: l1.id, borrowerId: l1.borrowerId }
    for (const ctx of [admin, borrower]) {
      await expect(readSettings(env.DB, ctx)).rejects.toThrow('lender only')
      await expect(writeSettings(env.DB, ctx, base, NOW)).rejects.toThrow('lender only')
    }
    expect(await everything()).toBe('[[],[],[]]')
  })
})
