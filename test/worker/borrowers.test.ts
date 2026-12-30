// A lender's borrower management (docs/data-model.md, "Borrower management, as built"). Loan figures
// are typed from docs/loan-rules.md; the clock is the test's own.
import { applyD1Migrations, env, reset } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seedLoanStatements } from '../../scripts/seed-loans.mjs'
import type {
  Borrower,
  BorrowerDetailResponse,
  BorrowerListResponse,
  CreateBorrowerResponse,
  ResetBorrowerPasswordResponse,
} from '../../src/shared/api'
import { createApp } from '../../src/worker/app'
import { newPasswordHash, sha256Hex, TEMP_PASSWORD_SECONDS } from '../../src/worker/credentials.mjs'
import {
  findBorrowerByRequestKey,
  getBorrower,
  readBorrowerLoans,
  resetBorrowerPassword,
  searchBorrowers,
  updateBorrower,
  type Ctx,
} from '../../src/worker/data'
import { accountRow, insert, key, makeEvent, makeLender, makeLoan, scalar, sql, type Lender } from './seed'

const origin = 'http://app.test'
const PASSWORD = 'correct horse battery'
const OTHER = 'another fine password'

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
  secret?: null
}

function call(path: string, options: Call = {}) {
  const method = options.method ?? (options.body !== undefined || options.rawBody !== undefined ? 'POST' : 'GET')
  const headers: Record<string, string> = {}
  if (method !== 'GET' && options.origin !== null) headers.Origin = options.origin ?? origin
  if (options.cookie) headers.Cookie = options.cookie
  const body = options.body !== undefined ? JSON.stringify(options.body) : options.rawBody
  if (body !== undefined) headers['Content-Type'] = options.type ?? 'application/json'
  const bindings = options.secret === null ? { DB: env.DB } : env
  return app.request(`${origin}${path}`, { method, headers, body }, bindings)
}

const post = (path: string, body?: unknown, cookie = one) => call(path, { method: 'POST', body, cookie })

const person = { name: 'Dina Cruz', email: 'dina@example.com', mobile: '0917 123 4567', address: '12 Mabini St.' }
const create = (body: Record<string, unknown> = {}, cookie = one) =>
  post('/api/borrowers', { ...person, requestKey: 'form-key-1', ...body }, cookie)

async function made(body: Record<string, unknown> = {}, cookie = one) {
  const res = await create(body, cookie)
  expect(res.status).toBe(200)
  const data = (await res.json()) as CreateBorrowerResponse
  if (data.alreadyCreated) throw new Error('expected a new borrower')
  return data
}

async function search(body: Record<string, unknown> = {}, cookie = one) {
  const res = await post('/api/borrowers/search', body, cookie)
  expect(res.status).toBe(200)
  return (await res.json()) as BorrowerListResponse
}
const names = async (body: Record<string, unknown> = {}) => (await search(body)).borrowers.map((b) => b.name)

async function view(id: number, cookie = one) {
  const res = await call(`/api/borrowers/${id}`, { cookie })
  expect(res.status).toBe(200)
  return (await res.json()) as BorrowerDetailResponse
}

const signIn = (email: string, password = PASSWORD, lenderCode?: string) =>
  call('/api/auth/sign-in', { body: { email, password, lenderCode } })
const me = async (cookie: string) => (await call('/api/auth/me', { cookie })).status

async function code(res: Response | Promise<Response>) {
  return ((await (await res).json()) as { error?: { code: string } }).error?.code
}
async function refusal(res: Response | Promise<Response>) {
  const answered = await res
  return [answered.status, await code(answered)]
}

/** A session stored directly; sign-in has its own tests. The sessions trigger reads the real clock. */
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

async function setPassword(accountId: number, password: string) {
  const stored = await newPasswordHash(env.APP_SECRET, password)
  await sql(
    `UPDATE accounts SET password_hash = ?, password_salt = ?, hash_algorithm = ?, hash_cost = ?,
       must_change_password = 0, temp_expires_at = NULL WHERE id = ?`,
    stored.hash,
    stored.salt,
    stored.algorithm,
    stored.cost,
    accountId,
  ).run()
}

const count = (table: string, where = '1') => scalar(`SELECT count(*) FROM ${table} WHERE ${where}`)
const rows = async (query: string) => (await sql(query).all<Record<string, unknown>>()).results
const audit = () =>
  rows(`SELECT actor_account_id, action, lender_id, record_type, record_id, old_values, new_values
        FROM audit_log ORDER BY id`)
const entry = (action: string, record: number, type = 'borrower', lender = l1) => ({
  actor_account_id: lender.accountId,
  action,
  lender_id: lender.id,
  record_type: type,
  record_id: record,
  old_values: null as string | null,
  new_values: null as string | null,
})
const everything = async () =>
  JSON.stringify([
    await rows('SELECT * FROM borrowers ORDER BY id'),
    await rows('SELECT * FROM accounts ORDER BY id'),
    await rows('SELECT * FROM sign_in_throttle ORDER BY key_hash'),
    await audit(),
  ])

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
  for (const id of [l1.accountId, l2.accountId]) await setPassword(id, PASSWORD)
  one = await sessionFor(l1.accountId)
  two = await sessionFor(l2.accountId)
})
afterEach(() => vi.restoreAllMocks())

/** Every borrower operation with a body that would succeed on the owner's borrower `id`. */
const operations = (id: number | string): [string, string, unknown?][] => [
  ['POST', '/api/borrowers/search', {}],
  ['POST', '/api/borrowers', { ...person, requestKey: 'refused-key' }],
  ['GET', `/api/borrowers/${id}`],
  ['POST', `/api/borrowers/${id}/update`, person],
  ['POST', `/api/borrowers/${id}/reset-password`],
]

describe('who may manage borrowers', () => {
  async function refused(cookie: string | undefined, id: number, status: number, error: string) {
    for (const [method, path, body] of operations(id)) {
      expect([path, ...(await refusal(call(path, { method, body, cookie })))]).toEqual([path, status, error])
    }
  }

  it('refuses the admin, borrowers and signed out, whatever the id, and writes nothing', async () => {
    await insert('accounts', accountRow('admin', 'admin@example.com', null)).run()
    const adminId = await scalar("SELECT id FROM accounts WHERE role = 'admin'")
    await setPassword(l1.borrowerAccountId, PASSWORD)
    const callers = [
      [await sessionFor(adminId), 403, 'forbidden'],
      [await sessionFor(l1.borrowerAccountId), 403, 'forbidden'],
      [undefined, 401, 'unauthorized'],
    ] as const
    const before = await everything()
    for (const [cookie, status, error] of callers) {
      for (const id of [l1.borrowerId, l2.borrowerId, 999]) await refused(cookie, id, status, error)
    }
    // A lender whose own password is still temporary.
    const third = await makeLender('THRD23')
    const after = await everything()
    await refused(await sessionFor(third.accountId), third.borrowerId, 403, 'password_change_required')
    expect(await everything()).toBe(after)
    expect(after).not.toBe(before)
  })

  it.each(['other lender', '0', '-1', '1.5', 'abc', '01', '99999999999999999999', '999'])(
    'answers one and the same not found for the id %s, with any body',
    async (which) => {
      const id = which === 'other lender' ? l2.borrowerId : which
      const missing = await (await call('/api/borrowers/424242', { cookie: one })).text()
      const before = await everything()
      const answers = [
        await call(`/api/borrowers/${id}`, { cookie: one }),
        await post(`/api/borrowers/${id}/update`, person),
        await post(`/api/borrowers/${id}/update`, { name: '', email: 'no' }),
        await call(`/api/borrowers/${id}/update`, { rawBody: '{', cookie: one }),
        await post(`/api/borrowers/${id}/reset-password`),
        await call(`/api/borrowers/${id}/reset-password`, { method: 'POST', cookie: one, secret: null }),
      ]
      for (const res of answers) expect([res.status, await res.text()]).toEqual([404, missing])
      expect(await everything()).toBe(before)
    },
  )

  it('refuses a foreign or missing Origin, the wrong method and unreadable bodies', async () => {
    const before = await everything()
    for (const [method, path, body] of operations(l1.borrowerId)) {
      if (method === 'GET') continue
      for (const sent of [null, 'http://evil.test']) {
        expect(await code(call(path, { method, body, cookie: one, origin: sent }))).toBe('forbidden_origin')
      }
    }
    for (const [method, path, allow] of [
      ['GET', '/api/borrowers', 'POST'],
      ['GET', '/api/borrowers/search', 'POST'],
      ['POST', `/api/borrowers/${l1.borrowerId}`, 'GET, HEAD'],
      ['GET', `/api/borrowers/${l1.borrowerId}/update`, 'POST'],
      ['GET', `/api/borrowers/${l1.borrowerId}/reset-password`, 'POST'],
    ] as const) {
      const res = await call(path, { method, cookie: one })
      expect([path, res.status, res.headers.get('allow')]).toEqual([path, 405, allow])
    }
    const bodies: [Call, number][] = [
      [{ rawBody: '{' }, 400],
      [{ rawBody: '{}', type: 'text/plain' }, 400],
      [{ body: [] }, 400],
      [{ body: { ...person, name: 1, search: 1, requestKey: 'abcdefgh' } }, 400],
      [{ body: { ...person, address: null, page: '2', requestKey: 'abcdefgh' } }, 400],
      [{ body: { name: 'x'.repeat(9000) } }, 413],
    ]
    for (const path of ['/api/borrowers', '/api/borrowers/search', `/api/borrowers/${l1.borrowerId}/update`]) {
      for (const [options, status] of bodies) {
        const res = await call(path, { ...options, method: 'POST', cookie: one })
        expect([path, res.status, res.headers.get('cache-control')]).toEqual([path, status, 'no-store'])
      }
    }
    expect(await everything()).toBe(before)
  })

  it('takes no lender, id, role or password from the request', async () => {
    const extra = { lenderId: l2.id, id: l2.borrowerId, borrowerId: l2.borrowerId, role: 'admin', password: OTHER, mustChangePassword: false }
    const data = await made(extra)
    expect(data.borrower.id).not.toBe(l2.borrowerId)
    expect(data.temporaryPassword).not.toBe(OTHER)
    expect(await rows(`SELECT role, lender_id, must_change_password FROM accounts WHERE borrower_id = ${data.borrower.id}`))
      .toEqual([{ role: 'borrower', lender_id: l1.id, must_change_password: 1 }])
    expect((await search({ lenderId: l2.id })).borrowers.map((b) => b.id)).not.toContain(l2.borrowerId)
    await post(`/api/borrowers/${l1.borrowerId}/update`, { ...person, ...extra, email: 'b.tama23@example.com' })
    expect(await scalar<string>('SELECT name FROM borrowers WHERE id = ?', l2.borrowerId)).toBe('Borrower')
  })

  it('checks the role and scopes by the session again in the data functions', async () => {
    const admin = { accountId: 1, role: 'admin', lenderId: null } as Ctx
    const mine = { accountId: l1.accountId, role: 'lender', lenderId: l1.id } as Ctx
    const password = await newPasswordHash(env.APP_SECRET, OTHER)
    const change = { name: 'X', mobile: '0917 000 0000', address: null, email: 'x@example.com', now: clock }
    const reissue = { password, lockoutKey: 'a', now: clock, expiresAt: clock + TEMP_PASSWORD_SECONDS }
    await makeLoan(l2)
    const before = await everything()

    await expect(async () => searchBorrowers(env.DB, admin, { search: '', limit: 1, offset: 0 })).rejects.toThrow('lender only')
    await expect(async () => getBorrower(env.DB, admin, l1.borrowerId)).rejects.toThrow('lender only')
    await expect(readBorrowerLoans(env.DB, admin, [l1.borrowerId])).rejects.toThrow('lender only')
    await expect(updateBorrower(env.DB, admin, l1.borrowerId, change)).rejects.toThrow('lender only')
    await expect(resetBorrowerPassword(env.DB, admin, l1.borrowerId, reissue)).rejects.toThrow('lender only')

    expect(await getBorrower(env.DB, mine, l2.borrowerId)).toBeNull()
    expect(await readBorrowerLoans(env.DB, mine, [l2.borrowerId])).toEqual([])
    const theirKey = await scalar<string>('SELECT request_key FROM borrowers WHERE id = ?', l2.borrowerId)
    expect(await findBorrowerByRequestKey(env.DB, mine, theirKey)).toBeNull()
    await updateBorrower(env.DB, mine, l2.borrowerId, change)
    await resetBorrowerPassword(env.DB, mine, l2.borrowerId, reissue)
    expect(await everything()).toBe(before)
  })
})

describe('a suspended lender', () => {
  const suspend = () => sql("UPDATE lenders SET status = 'suspended' WHERE id = ?", l1.id).run()

  it('is signed out of every borrower route', async () => {
    await suspend()
    for (const [method, path, body] of operations(l1.borrowerId)) {
      expect([path, ...(await refusal(call(path, { method, body, cookie: one })))]).toEqual([path, 401, 'unauthorized'])
    }
  })

  /** Suspends the lender just before the next write batch, after the session and reads have passed. */
  function suspendBeforeWrite(skip: number) {
    const real = env.DB.batch.bind(env.DB)
    vi.spyOn(env.DB, 'batch').mockImplementation(async (statements) => {
      if (skip-- === 0) await suspend()
      return real(statements)
    })
  }

  it.each([
    ['create', () => create()],
    ['edit', () => post(`/api/borrowers/${l1.borrowerId}/update`, person)],
    ['email case only', () => post(`/api/borrowers/${l1.borrowerId}/update`, { ...person, name: 'Borrower', mobile: '0900 111 2222', address: '', email: 'B.TAMA23@example.com' })],
    ['reset', () => post(`/api/borrowers/${l1.borrowerId}/reset-password`)],
  ])('suspended in the middle of %s: answers 401 and writes nothing', async (_name, run) => {
    const before = await everything()
    suspendBeforeWrite(0)
    expect(await refusal(run())).toEqual([401, 'unauthorized'])
    expect(await everything()).toBe(before)
  })
})

describe('the list', () => {
  async function add(lender: Lender, name: string, email: string) {
    await insert('borrowers', { lender_id: lender.id, name, mobile: '0900 000 0000', request_key: key() }).run()
    const id = await scalar('SELECT max(id) FROM borrowers')
    await insert('accounts', accountRow('borrower', email, lender.id, id)).run()
    return id
  }

  it('holds the lender’s own borrowers, ordered by name ignoring case, then id', async () => {
    const zed = await add(l1, 'zed', 'z@example.com')
    const first = await add(l1, 'Amy', 'amy1@example.com')
    const second = await add(l1, 'amy', 'amy2@example.com')
    await add(l2, 'Amy Secret', 'secret@example.com')

    const found = await search()
    expect(found).toMatchObject({ total: 4, page: 1, pageSize: 50 })
    expect(found.borrowers.map((b) => b.id)).toEqual([first, second, l1.borrowerId, zed])
    expect(found.borrowers[0]).toEqual({
      id: first,
      name: 'Amy',
      email: 'amy1@example.com',
      mobile: '0900 000 0000',
      loanCount: 0,
      totalOwedCentavos: 0,
    })
    expect(JSON.stringify(found)).not.toMatch(/Secret|BUKAS|bukas/i)
    expect((await search({ search: 'secret' }))).toMatchObject({ total: 0, borrowers: [] })
  })

  it('searches names and emails for the text as typed, ignoring ASCII case', async () => {
    await add(l1, 'Percy 100% Sure', 'percy@example.com')
    await add(l1, 'Under_Score', 'under@example.com')
    await add(l1, "Sean O'Brien \"Jr\"", 'sob@Example.org')
    await add(l1, 'Ñora Peña', 'nora@example.com')
    await add(l2, 'Percy Other', 'percy@example.com')

    for (const [typed, expected] of [
      ['%', ['Percy 100% Sure']],
      ['_', ['Under_Score']],
      ["o'b", ["Sean O'Brien \"Jr\""]],
      ['"jr"', ["Sean O'Brien \"Jr\""]],
      ['EXAMPLE.ORG', ["Sean O'Brien \"Jr\""]],
      ['  percy  ', ['Percy 100% Sure']],
      ['ñora', []],
      ['Ñora', ['Ñora Peña']],
      ['nobody at all', []],
      ['x'.repeat(254), []],
    ] as const) {
      expect([typed, await names({ search: typed })]).toEqual([typed, expected])
    }
    expect(await code(post('/api/borrowers/search', { search: 'x'.repeat(255) }))).toBe('invalid_request')
    expect(JSON.stringify(logs)).not.toContain('percy')
  })

  it('pages by 50 with the total of all matches', async () => {
    for (let n = 1; n <= 100; n++) await add(l1, `Page ${String(n).padStart(3, '0')}`, `p${n}@example.com`)
    // With the one makeLender made: 101.
    expect((await search()).borrowers).toHaveLength(50)
    expect((await search({ page: 2 })).borrowers).toHaveLength(50)
    expect(await search({ page: 3 })).toMatchObject({ total: 101, page: 3 })
    expect((await search({ page: 3 })).borrowers).toHaveLength(1)
    expect(await search({ page: 4 })).toMatchObject({ total: 101, borrowers: [] })
    expect(await search({ page: Number.MAX_SAFE_INTEGER })).toMatchObject({ total: 101, borrowers: [] })
    expect(await search({ search: 'page 0', page: 2 })).toMatchObject({ total: 99, borrowers: { length: 49 } })
    for (const page of [0, -1, 1.5, 1e300]) {
      expect(await code(post('/api/borrowers/search', { page }))).toBe('invalid_request')
    }
  })

  it('takes the same number of queries however many borrowers and loans there are', async () => {
    const used = async () => {
      const batch = vi.spyOn(env.DB, 'batch')
      const prepare = vi.spyOn(env.DB, 'prepare')
      await search()
      const counts = [batch.mock.calls.length, prepare.mock.calls.length]
      batch.mockRestore()
      prepare.mockRestore()
      return counts
    }
    await makeLoan(l1)
    const few = await used()
    for (let n = 0; n < 5; n++) {
      await makeLoan(l1, { borrowerId: await add(l1, `More ${n}`, `m${n}@example.com`) })
    }
    expect(await used()).toEqual(few)
    expect(few[0]).toBe(2)
  })
})

describe('loan counts and totals owed', () => {
  /** The seed's loans at DEMA23: the worked examples, dated around `today`. */
  async function seeded(today: string) {
    clock = noon(today)
    const lender = await makeLender('DEMA23')
    await setPassword(lender.accountId, PASSWORD)
    const ids: Record<string, number> = {}
    for (const name of ['Ana', 'Ben', 'Cora', 'Dino']) {
      await insert('borrowers', { lender_id: lender.id, name, mobile: '0900', request_key: `seed-DEMA23-${name}` }).run()
      ids[name] = await scalar('SELECT max(id) FROM borrowers')
      await insert('accounts', accountRow('borrower', `${name}@example.com`, lender.id, ids[name])).run()
    }
    await env.DB.batch(seedLoanStatements(today, 'DEMA23').map((statement) => env.DB.prepare(statement)))
    return { lender, ids, cookie: await sessionFor(lender.accountId) }
  }

  it.each(['2024-02-29', '2025-05-31', '2026-03-25'])('match the sheet for the seed made on %s', async (today) => {
    const { ids, cookie } = await seeded(today)
    const list = (await search({}, cookie)).borrowers
    const owed = Object.fromEntries(list.map((b) => [b.name, [b.loanCount, b.totalOwedCentavos]]))
    // Ana: E7 has 5,500.00 principal left; the other loan is cancelled. Cora: paid off.
    // Ben: E8 (instalment 2 overdue) and E2 one day late.
    const ana = owed.Ana![1]!
    expect(owed).toEqual({
      Ana: [2, ana],
      Ben: [2, expect.any(Number)],
      Borrower: [0, 0],
      Cora: [1, 0],
      Dino: [0, 0],
    })
    const anaView = await view(ids.Ana!, cookie)
    expect(anaView.totalOwedCentavos).toBe(ana)
    // E7 after the advance: total owed 7,000.00.
    expect(ana).toBe(c('7,000.00'))
    expect(anaView.loans.map((l) => l.figures)).toEqual(
      expect.arrayContaining([
        { status: 'active', totalOwedCentavos: c('7,000.00'), overdueCentavos: 0 },
        { status: 'cancelled', totalOwedCentavos: 0, overdueCentavos: 0 },
      ]),
    )
    // E8 before the payoff: 10,941.66 owed, 2,275.00 overdue. E2 unpaid: 13,000.00 less the interest
    // difference (11,821.05 in all), its first instalment 1,970.17 overdue.
    const ben = await view(ids.Ben!, cookie)
    expect(ben.loans.map((l) => l.figures).sort((a, b) => a!.overdueCentavos - b!.overdueCentavos)).toEqual([
      { status: 'active', totalOwedCentavos: c('11,821.05'), overdueCentavos: c('1,970.17') },
      { status: 'active', totalOwedCentavos: c('10,941.66'), overdueCentavos: c('2,275.00') },
    ])
    expect(ben.totalOwedCentavos).toBe(c('22,762.71'))
    expect(owed.Ben![1]).toBe(c('22,762.71'))
    expect((await view(ids.Cora!, cookie)).loans[0]!.figures).toEqual({
      status: 'fully_paid',
      totalOwedCentavos: 0,
      overdueCentavos: 0,
    })
  })

  it('give the detail only what it names, latest release first', async () => {
    const { ids, cookie } = await seeded('2026-03-25')
    const detail = await view(ids.Ben!, cookie)
    expect(Object.keys(detail).sort()).toEqual(['asOf', 'borrower', 'loans', 'totalOwedCentavos'])
    expect(Object.keys(detail.borrower).sort()).toEqual(['address', 'email', 'id', 'mobile', 'name'])
    expect(detail.borrower).toMatchObject({ name: 'Ben', address: null })
    expect(detail.loans.map((l) => Object.keys(l).sort())).toEqual(
      Array(2).fill(['figures', 'id', 'principalCentavos', 'releaseDate']),
    )
    expect(detail.loans.map((l) => l.releaseDate)).toEqual(['2026-03-05', '2026-01-14'])
    const text = JSON.stringify([detail, await view(ids.Ana!, cookie)])
    expect(text).not.toMatch(/seed-|entered twice|request|created|reason/i)
  })

  it('mark only the borrower with a loan that cannot be calculated', async () => {
    const good = await makeLoan(l1)
    await insert('borrowers', { lender_id: l1.id, name: 'Broken', mobile: '0900', request_key: key() }).run()
    const broken = await scalar('SELECT max(id) FROM borrowers')
    await insert('accounts', accountRow('borrower', 'broken@example.com', l1.id, broken)).run()
    await makeLoan(l1, { borrowerId: broken })
    const bad = await makeLoan(l1, { borrowerId: broken })
    // The database allows this; the rules do not: more cash than the loan can take.
    await makeEvent(l1, bad, { date: '2026-02-10', cash: c('99,999.00') })

    const list = (await search()).borrowers
    expect(list.map((b) => [b.name, b.loanCount, b.totalOwedCentavos])).toEqual([
      ['Borrower', 1, expect.any(Number)],
      ['Broken', 2, null],
    ])
    const detail = await view(broken)
    expect(detail.totalOwedCentavos).toBeNull()
    expect(detail.loans.find((l) => l.id === bad)!.figures).toBeNull()
    expect(detail.loans.find((l) => l.id !== bad)!.figures).not.toBeNull()
    expect((await view(l1.borrowerId)).loans.map((l) => l.id)).toEqual([good])
    expect(logs[0]).toEqual(['loan figures unavailable', bad, expect.stringContaining('inconsistent loan data')])
  })
})

describe('creating a borrower', () => {
  it('writes the borrower, its temporary login and one audit row', async () => {
    const data = await made({ name: '  Dina Cruz  ', email: ' Dina@Example.com ', mobile: ' +63 917-123 4567 ', address: '  ' })
    const { id } = data.borrower
    expect(data.borrower).toEqual({ id, name: 'Dina Cruz', email: 'Dina@Example.com', mobile: '+63 917-123 4567', address: null })
    expect(data.temporaryPassword).toMatch(/^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/)
    expect(data.temporaryPasswordExpiresAt).toBe(clock + TEMP_PASSWORD_SECONDS)
    expect(await rows(`SELECT role, lender_id, must_change_password, temp_expires_at, password_set_at, password_reset_at
                       FROM accounts WHERE borrower_id = ${id}`)).toEqual([
      {
        role: 'borrower',
        lender_id: l1.id,
        must_change_password: 1,
        temp_expires_at: clock + TEMP_PASSWORD_SECONDS,
        password_set_at: clock,
        password_reset_at: null,
      },
    ])
    expect(await audit()).toEqual([entry('borrower.create', id)])
  })

  it('takes a body without an address', async () => {
    const res = await post('/api/borrowers', { name: 'N', email: 'n@example.com', mobile: '1234567', requestKey: 'no-address' })
    expect(((await res.json()) as { borrower: Borrower }).borrower.address).toBeNull()
  })

  it('never stores, logs or repeats the temporary password', async () => {
    const data = await made()
    const seen = [
      await (await create()).text(),
      JSON.stringify(await search()),
      JSON.stringify(await view(data.borrower.id)),
      await everything(),
      JSON.stringify(await rows('SELECT * FROM sessions')),
      JSON.stringify(logs),
    ]
    for (const text of seen) expect(text).not.toContain(data.temporaryPassword)
  })

  it('answers a repeated request key with the stored borrower and no password, per lender', async () => {
    const first = await made()
    const before = await everything()
    for (const body of [{}, { name: 'Edited', email: 'edited@example.com' }, { email: 'b.tama23@example.com' }]) {
      expect(await (await create(body)).json()).toEqual({ borrower: first.borrower, alreadyCreated: true })
    }
    expect(await everything()).toBe(before)
    const theirs = await made({}, two)
    expect(theirs.borrower.id).not.toBe(first.borrower.id)
  })

  it('makes one borrower from the same form sent twice at once', async () => {
    const answers = await Promise.all([create(), create()])
    expect(answers.map((r) => r.status)).toEqual([200, 200])
    const bodies = (await Promise.all(answers.map((r) => r.json()))) as CreateBorrowerResponse[]
    expect(bodies.map((b) => b.alreadyCreated).sort()).toEqual([false, true])
    expect(bodies[0]!.borrower).toEqual(bodies[1]!.borrower)
    expect(await count('borrowers', `lender_id = ${l1.id}`)).toBe(2)
    expect(await count('audit_log')).toBe(1)
  })

  it('refuses an email of the same lender only, whatever its case, also when raced', async () => {
    const res = await create({ email: 'B.Tama23@EXAMPLE.com' })
    expect(await res.json()).toEqual({
      error: { code: 'email_taken', message: 'That email is already used by another of your borrowers.' },
    })
    const answers = await Promise.all([create(), create({ requestKey: 'form-key-2' })])
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409])
    expect(await count('borrowers', `lender_id = ${l1.id}`)).toBe(2)
    expect(await count('accounts', `lender_id = ${l1.id} AND role = 'borrower'`)).toBe(2)
    expect(await count('audit_log')).toBe(1)
    // The same email at another lender, a lender's own and the admin's are all allowed.
    await made({}, two)
    await insert('accounts', accountRow('admin', 'admin@example.com', null)).run()
    await made({ email: 'admin@example.com', requestKey: 'form-key-3' })
    await made({ email: 'tama23@example.com', requestKey: 'form-key-4' })
  })

  it.each(['accounts', 'audit_log'])('leaves nothing when the %s insert fails, and logs no details', async (table) => {
    await sql(`CREATE TRIGGER test_fail BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'test'); END`).run()
    const before = await everything()
    const res = await create()
    expect(res.status).toBe(500)
    expect(await everything()).toBe(before)
    const seen = JSON.stringify([await res.text(), logs.map((line) => line.map(String))])
    expect(seen).not.toMatch(/Dina|dina@|0917|Mabini/)
  })

  it('fails closed without the secret', async () => {
    const before = await everything()
    for (const [path, body] of [
      ['/api/borrowers', { ...person, requestKey: 'no-secret-key' }],
      [`/api/borrowers/${l1.borrowerId}/reset-password`, undefined],
    ] as const) {
      expect(await refusal(call(path, { method: 'POST', body, cookie: one, secret: null }))).toEqual([503, 'sign_in_unavailable'])
    }
    expect(await everything()).toBe(before)
  })

  it.each(['1234567', 'x'.repeat(65), 'has a space', ''])('refuses the request key %j', async (requestKey) => {
    expect(await code(create({ requestKey }))).toBe('invalid_request')
    expect(await count('audit_log')).toBe(0)
  })
})

describe('field rules, on create and edit alike', () => {
  const cases: [string, unknown, string | undefined, unknown?][] = [
    ['name', '', 'invalid_name'],
    ['name', '   ', 'invalid_name'],
    ['name', 'x'.repeat(101), 'invalid_name'],
    ['name', '\u200B', 'invalid_name'],
    ['name', 'a\tb', 'invalid_name'],
    ['name', '\u202Eabc', 'invalid_name'],
    ['name', 'x', undefined, 'x'],
    ['name', '\u{1F600}'.repeat(100), undefined, '\u{1F600}'.repeat(100)],
    ['name', 'Ñoño', undefined, 'Ñoño'],
    ['mobile', '123456', 'invalid_mobile'],
    ['mobile', '1234567', undefined, '1234567'],
    ['mobile', '1'.repeat(20), undefined, '1'.repeat(20)],
    ['mobile', '1'.repeat(21), 'invalid_mobile'],
    ['mobile', ` ${'1'.repeat(20)} `, undefined, '1'.repeat(20)],
    ['mobile', '123-456 +', 'invalid_mobile'],
    ['mobile', '1-2-3-4-5-6-7', undefined, '1-2-3-4-5-6-7'],
    ['mobile', '       ', 'invalid_mobile'],
    ['mobile', '-------', 'invalid_mobile'],
    ['mobile', '0917 abc 4567', 'invalid_mobile'],
    ['mobile', '(02) 1234 567', 'invalid_mobile'],
    ['mobile', '0917\t1234567', 'invalid_mobile'],
    ['mobile', '１２３４５６７', 'invalid_mobile'],
    ['address', '', undefined, null],
    ['address', '    ', undefined, null],
    ['address', '\u200B', undefined, null],
    ['address', ' \u200B\u00AD\u2060 \u3164\u2800 ', undefined, null],
    ['address', '\u{1F468}\u200D\u{1F469}', undefined, '\u{1F468}\u200D\u{1F469}'],
    ['address', '  Blk 1, Lot 2  ', undefined, 'Blk 1, Lot 2'],
    ['address', 'x'.repeat(200), undefined, 'x'.repeat(200)],
    ['address', '\u{1F600}'.repeat(200), undefined, '\u{1F600}'.repeat(200)],
    ['address', 'x'.repeat(201), 'invalid_address'],
    ['address', 'a\nb', 'invalid_address'],
    ['address', 'a\u2028b', 'invalid_address'],
    ['address', 'a\u0000b', 'invalid_address'],
    ['address', 'a\u202Eb', 'invalid_address'],
    ['address', 'a\uD800b', 'invalid_address'],
    ['email', 'nobody', 'invalid_email'],
    ['email', 'a b@example.com', 'invalid_email'],
    ['email', 'tamá@example.com', 'invalid_email'],
    ['email', `${'a'.repeat(243)}@example.com`, 'invalid_email'],
    ['email', `${'a'.repeat(242)}@example.com`, undefined, `${'a'.repeat(242)}@example.com`],
  ]

  it.each(cases)('%s %j', async (field, value, error, stored) => {
    for (const res of [
      await create({ [field]: value }),
      await post(`/api/borrowers/${l1.borrowerId}/update`, { ...person, email: 'other@example.com', [field]: value }),
    ]) {
      if (error) expect(await refusal(res)).toEqual([400, error])
      else {
        expect(res.status).toBe(200)
        expect(((await res.json()) as { borrower: Record<string, unknown> }).borrower[field]).toBe(stored)
      }
      // The second of an accepted pair would clash on the email.
      if (field === 'email' && !error) break
    }
  })
})

describe('editing a borrower', () => {
  const update = (body: Record<string, unknown>) => post(`/api/borrowers/${l1.borrowerId}/update`, body)
  const stored = { name: 'Borrower', email: 'b.tama23@example.com', mobile: '0900 000 0000', address: '' }

  beforeEach(async () => {
    await sql('UPDATE borrowers SET mobile = ? WHERE id = ?', stored.mobile, l1.borrowerId).run()
    await setPassword(l1.borrowerAccountId, PASSWORD)
  })

  it('saves the details and keeps only the changed field names in the audit log', async () => {
    const res = await update({ ...stored, name: 'New Name', mobile: '0999 888 7777', address: 'New Street' })
    expect(await res.json()).toEqual({
      borrower: { id: l1.borrowerId, name: 'New Name', email: stored.email, mobile: '0999 888 7777', address: 'New Street' },
    })
    expect(await audit()).toEqual([
      { ...entry('borrower.update', l1.borrowerId), new_values: '{"fields":["name","mobile","address"]}' },
    ])
    await update({ ...stored, name: 'New Name', mobile: '0999 888 7777', address: '' })
    expect((await audit())[1]).toMatchObject({ new_values: '{"fields":["address"]}', old_values: null })
  })

  it('writes nothing when nothing changes', async () => {
    const before = await everything()
    expect((await update({ ...stored, name: '  Borrower  ', address: '  ' })).status).toBe(200)
    expect(await everything()).toBe(before)
  })

  it('ends that login’s sessions on a new email, with the old and new email in the audit log', async () => {
    const theirs = await sessionFor(l1.borrowerAccountId)
    const res = await update({ ...stored, email: 'moved@example.com' })
    expect(res.status).toBe(200)
    expect(await audit()).toEqual([
      {
        ...entry('borrower.update', l1.borrowerId),
        old_values: '{"email":"b.tama23@example.com"}',
        new_values: '{"fields":["email"],"email":"moved@example.com"}',
      },
    ])
    expect(await me(theirs)).toBe(401)
    expect(await me(one)).toBe(200)
    expect((await signIn(stored.email, PASSWORD, 'TAMA23')).status).toBe(401)
    expect((await signIn('moved@example.com', PASSWORD, 'TAMA23')).status).toBe(200)
  })

  it('keeps the sessions on a change of case alone, which is saved and audited', async () => {
    const theirs = await sessionFor(l1.borrowerAccountId)
    await update({ ...stored, email: 'B.Tama23@example.com' })
    expect(await scalar<string>('SELECT email FROM accounts WHERE id = ?', l1.borrowerAccountId)).toBe('B.Tama23@example.com')
    expect((await audit())[0]).toMatchObject({ new_values: '{"fields":["email"],"email":"B.Tama23@example.com"}' })
    expect(await me(theirs)).toBe(200)
  })

  it('refuses another own borrower’s email, also when raced, saving nothing', async () => {
    await made({ email: 'taken@example.com' })
    const before = await everything()
    expect(await refusal(update({ ...stored, name: 'Changed', email: 'TAKEN@example.com' }))).toEqual([409, 'email_taken'])
    expect(await everything()).toBe(before)

    const real = env.DB.batch.bind(env.DB)
    vi.spyOn(env.DB, 'batch').mockImplementationOnce(async (statements) => {
      await insert('borrowers', { lender_id: l1.id, name: 'Racer', mobile: '0900', request_key: key() }).run()
      const id = await scalar('SELECT max(id) FROM borrowers')
      await insert('accounts', accountRow('borrower', 'raced@example.com', l1.id, id)).run()
      return real(statements)
    })
    expect(await refusal(update({ ...stored, name: 'Changed', email: 'raced@example.com' }))).toEqual([409, 'email_taken'])
    expect(await count('audit_log', "action = 'borrower.update'")).toBe(0)
    expect(await scalar<string>('SELECT name FROM borrowers WHERE id = ?', l1.borrowerId)).toBe('Borrower')
  })

  it('takes an email another lender’s borrower has', async () => {
    expect((await update({ ...stored, email: 'b.bukas4@example.com' })).status).toBe(200)
  })

  it('needs every field', async () => {
    for (const missing of ['name', 'email', 'mobile', 'address']) {
      const body: Record<string, unknown> = { ...stored }
      delete body[missing]
      expect([missing, await code(update(body))]).toEqual([missing, 'invalid_request'])
    }
  })
})

describe('a new temporary password', () => {
  const resetPassword = async () => {
    const res = await post(`/api/borrowers/${l1.borrowerId}/reset-password`)
    expect(res.status).toBe(200)
    return (await res.json()) as ResetBorrowerPasswordResponse
  }
  const login = 'b.tama23@example.com'

  beforeEach(async () => {
    // Signing in with a temporary password: the sessions trigger compares its expiry with the real clock.
    clock = Math.floor(Date.now() / 1000)
    await setPassword(l1.borrowerAccountId, PASSWORD)
  })

  it('replaces the password, ends that borrower’s sessions and is audited', async () => {
    const theirs = await sessionFor(l1.borrowerAccountId)
    const data = await resetPassword()
    expect(data.borrower).toMatchObject({ id: l1.borrowerId, email: login })
    expect(data.temporaryPasswordExpiresAt).toBe(clock + TEMP_PASSWORD_SECONDS)
    expect(await rows(`SELECT must_change_password, temp_expires_at, password_reset_at FROM accounts
                       WHERE id = ${l1.borrowerAccountId}`)).toEqual([
      { must_change_password: 1, temp_expires_at: clock + TEMP_PASSWORD_SECONDS, password_reset_at: clock },
    ])
    expect(await audit()).toEqual([entry('password.reset', l1.borrowerAccountId, 'account')])
    expect(await me(theirs)).toBe(401)
    expect(await me(one)).toBe(200)
    expect(JSON.stringify([await everything(), logs])).not.toContain(data.temporaryPassword)

    expect((await signIn(login, PASSWORD, 'TAMA23')).status).toBe(401)
    const res = await signIn(login, data.temporaryPassword, 'TAMA23')
    expect(await res.json()).toEqual({ user: { role: 'borrower', mustChangePassword: true } })
    clock += TEMP_PASSWORD_SECONDS
    expect(await code(signIn(login, data.temporaryPassword, 'TAMA23'))).toBe('temp_password_expired')
  })

  it('clears that login’s lockout counter only', async () => {
    for (let n = 0; n < 6; n++) await signIn(login, 'wrong password', 'TAMA23')
    for (let n = 0; n < 6; n++) await signIn('b.bukas4@example.com', 'wrong password', 'BUKAS4')
    expect(await code(signIn(login, PASSWORD, 'TAMA23'))).toBe('locked')
    const kept = await rows(`SELECT key_hash, failures FROM sign_in_throttle WHERE kind = 'source'`)

    const data = await resetPassword()
    expect(await rows(`SELECT key_hash, failures FROM sign_in_throttle WHERE kind = 'source'`)).toEqual(kept)
    expect(await count('sign_in_throttle', "kind = 'account'")).toBe(1)
    expect((await signIn(login, data.temporaryPassword, 'TAMA23')).status).toBe(200)
    expect(await code(signIn('b.bukas4@example.com', PASSWORD, 'BUKAS4'))).toBe('locked')
  })
})
