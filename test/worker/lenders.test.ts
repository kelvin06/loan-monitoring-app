// The admin's lender management (docs/data-model.md, "Operations by role").
import { applyD1Migrations, env, reset } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CreateLenderResponse, LenderSummary, ResetLenderPasswordResponse } from '../../src/shared/api'
import { createApp } from '../../src/worker/app'
import { manilaDate } from '../../src/worker/engine/dates'
import { newPasswordHash, TEMP_PASSWORD_SECONDS } from '../../src/worker/credentials.mjs'
import { listLenders, resetLenderPassword, setLenderStatus, updateLender, type Ctx } from '../../src/worker/data'
import { accountRow, insert, makeLender, now, scalar, sql, type Lender } from './seed'

const origin = 'http://app.test'
const PASSWORD = 'correct horse battery'
const OTHER = 'another fine password'

let clock: number
let l1: Lender
let l2: Lender
let adminId: number
let admin: string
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

const post = (path: string, body?: unknown, cookie = admin) => call(path, { method: 'POST', body, cookie })
const create = (body: Record<string, unknown> = {}) =>
  post('/api/lenders', { name: 'New Lending', email: 'new@example.com', requestKey: 'form-key-1', ...body })

async function made(body: Record<string, unknown> = {}) {
  const res = await create(body)
  expect(res.status).toBe(200)
  const data = (await res.json()) as CreateLenderResponse
  if (data.alreadyCreated) throw new Error('expected a new lender')
  return data
}

const signIn = (email: string, password = PASSWORD, lenderCode?: string) =>
  call('/api/auth/sign-in', { body: { email, password, lenderCode } })
const cookieOf = (res: Response) => res.headers.get('set-cookie')!.split(';')[0]!
async function cookieFor(email: string, password = PASSWORD, code?: string) {
  const res = await signIn(email, password, code)
  expect(res.status).toBe(200)
  return cookieOf(res)
}
const me = (cookie: string) => call('/api/auth/me', { cookie })
const self = async (cookie: string) => (await (await call('/api/lender/self', { cookie })).json()) as Record<string, unknown>
const list = async () => ((await (await call('/api/lenders', { cookie: admin })).json()) as { lenders: LenderSummary[] }).lenders

async function code(res: Response | Promise<Response>) {
  return ((await (await res).json()) as { error?: { code: string } }).error?.code
}

async function setPassword(accountId: number, password: string, temporary = false) {
  const stored = await newPasswordHash(env.APP_SECRET, password)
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

const count = (table: string, where = '1') => scalar(`SELECT count(*) FROM ${table} WHERE ${where}`)
const rows = async (query: string) => (await sql(query).all<Record<string, unknown>>()).results
const audit = () =>
  rows(`SELECT actor_account_id, action, lender_id, record_type, record_id, old_values, new_values
        FROM audit_log ORDER BY id`)
const entry = (action: string, lender: number, type = 'lender', record = lender) => ({
  actor_account_id: adminId,
  action,
  lender_id: lender,
  record_type: type,
  record_id: record,
  old_values: null,
  new_values: null,
})
/** Everything the admin's writes could touch. */
const everything = async () =>
  JSON.stringify([
    await rows('SELECT * FROM lenders ORDER BY id'),
    await rows('SELECT * FROM accounts ORDER BY id'),
    await audit(),
  ])

beforeEach(async () => {
  await reset()
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
  clock = now()
  logs = []
  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logs.push(args))
  }
  l1 = await makeLender('TAMA23')
  l2 = await makeLender('BUKAS4')
  await insert('accounts', accountRow('admin', 'admin@example.com', null)).run()
  adminId = await scalar("SELECT id FROM accounts WHERE role = 'admin'")
  for (const id of [adminId, l1.accountId, l1.borrowerAccountId, l2.accountId, l2.borrowerAccountId]) {
    await setPassword(id, PASSWORD)
  }
  admin = await cookieFor('admin@example.com')
})
afterEach(() => vi.restoreAllMocks())

/** Every admin operation with a body that would succeed on lender `id`. */
const operations = (id: number | string): [string, string, unknown?][] => [
  ['GET', '/api/lenders'],
  ['POST', '/api/lenders', { name: 'X', email: 'x@example.com', requestKey: 'refused-key' }],
  ['POST', `/api/lenders/${id}/update`, { name: 'X', email: 'x@example.com' }],
  ['POST', `/api/lenders/${id}/suspend`],
  ['POST', `/api/lenders/${id}/reactivate`],
  ['POST', `/api/lenders/${id}/reset-password`],
]

describe('who may manage lenders', () => {
  async function refused(cookie: string | undefined, id: number | string, status: number, error: string) {
    for (const [method, path, body] of operations(id)) {
      const res = await call(path, { method, body, cookie })
      expect([path, res.status, await code(res)]).toEqual([path, status, error])
    }
  }

  it('refuses signed out, lenders and borrowers, whatever the id, and writes nothing', async () => {
    const callers = [
      [await cookieFor('tama23@example.com'), 403, 'forbidden'],
      [await cookieFor('b.tama23@example.com', PASSWORD, 'TAMA23'), 403, 'forbidden'],
      [await cookieFor('b.bukas4@example.com', PASSWORD, 'BUKAS4'), 403, 'forbidden'],
      [undefined, 401, 'unauthorized'],
    ] as const
    const before = await everything()
    for (const [cookie, status, error] of callers) {
      for (const id of [l1.id, l2.id, 999, 'abc']) await refused(cookie, id, status, error)
    }
    expect(await everything()).toBe(before)
  })

  it('refuses a temporary password of any role', async () => {
    for (const [id, email, lenderCode] of [
      [adminId, 'admin@example.com', undefined],
      [l1.accountId, 'tama23@example.com', undefined],
      [l1.borrowerAccountId, 'b.tama23@example.com', 'TAMA23'],
    ] as const) {
      await setPassword(id, PASSWORD, true)
      const cookie = await cookieFor(email, PASSWORD, lenderCode)
      await refused(cookie, l2.id, 403, 'password_change_required')
      const own = await call('/api/lender/self', { cookie })
      expect(await code(own)).toBe('password_change_required')
    }
    expect(await count('audit_log')).toBe(0)
  })

  it('refuses a foreign or missing Origin and the wrong method', async () => {
    const before = await everything()
    for (const [method, path, body] of operations(l1.id).slice(1)) {
      for (const sent of [null, 'http://evil.test']) {
        const res = await call(path, { method, body, cookie: admin, origin: sent })
        expect(await code(res)).toBe('forbidden_origin')
      }
      if (path === '/api/lenders') continue
      const get = await call(path, { cookie: admin })
      expect([get.status, get.headers.get('allow')]).toEqual([405, 'POST'])
    }
    const put = await call('/api/lenders', { method: 'PUT', cookie: admin })
    expect([put.status, put.headers.get('allow')]).toEqual([405, 'GET, HEAD, POST'])
    expect(await everything()).toBe(before)
  })

  it.each(['0', '-1', '1.5', 'abc', '01', '1e0', '99999999999999999999', '999'])(
    'answers not found for the lender id %s',
    async (id) => {
      const before = await everything()
      for (const [method, path, body] of operations(id).slice(2)) {
        const res = await call(path, { method, body, cookie: admin })
        expect([path, res.status, await code(res)]).toEqual([path, 404, 'not_found'])
      }
      expect(await everything()).toBe(before)
    },
  )

  it.each([
    ['not JSON', { rawBody: '{' }, 400],
    ['another content type', { rawBody: '{}', type: 'text/plain' }, 400],
    ['an array', { body: [] }, 400],
    ['a number for the name', { body: { name: 1, email: 'x@example.com', requestKey: 'abcdefgh' } }, 400],
    ['no email', { body: { name: 'X', requestKey: 'abcdefgh' } }, 400],
    ['over 8 KB', { body: { name: 'x'.repeat(9000), email: 'x@example.com', requestKey: 'abcdefgh' } }, 413],
  ] as [string, Call, number][])('refuses a create or update body that is %s', async (_case, options, status) => {
    const before = await everything()
    for (const path of ['/api/lenders', `/api/lenders/${l1.id}/update`]) {
      const res = await call(path, { ...options, method: 'POST', cookie: admin })
      expect(res.status).toBe(status)
    }
    expect(await everything()).toBe(before)
  })

  it('ignores extra fields', async () => {
    const extra = { id: l1.id, code: 'ZZZZZZ', status: 'suspended', role: 'admin', lenderId: l1.id, password: OTHER }
    const data = await made(extra)
    expect(data.lender).toMatchObject({ status: 'active' })
    expect(data.lender.code).not.toBe('ZZZZZZ')
    expect(data.temporaryPassword).not.toBe(OTHER)
    await post(`/api/lenders/${l2.id}/update`, { ...extra, name: 'Same id', email: 'bukas4@example.com' })
    expect((await list()).find((l) => l.id === l1.id)).toMatchObject({ name: 'Lender TAMA23', code: 'TAMA23' })
  })

  it('checks the role again in the data functions', async () => {
    const ctx: Ctx = { accountId: l1.accountId, role: 'lender', lenderId: l1.id, borrowerId: null, mustChangePassword: false }
    const before = await everything()
    const password = await newPasswordHash(env.APP_SECRET, OTHER)
    await expect(listLenders(env.DB, ctx)).rejects.toThrow('admin only')
    await expect(updateLender(env.DB, ctx, l2.id, { name: 'X', email: 'x@example.com', now: clock })).rejects.toThrow()
    await expect(setLenderStatus(env.DB, ctx, l2.id, 'suspended', clock)).rejects.toThrow()
    await expect(
      resetLenderPassword(env.DB, ctx, l2.id, { password, lockoutKey: 'a', now: clock, expiresAt: clock }),
    ).rejects.toThrow()
    expect(await everything()).toBe(before)
  })
})

describe('the list', () => {
  it('counts each lender’s borrowers, shows no borrower data and no money figures', async () => {
    const empty = await made({ name: 'aaa first' })
    await insert('borrowers', {
      lender_id: l1.id,
      name: 'Zyxwv Secret',
      mobile: '0999-SECRET',
      address: '1 Secret Street',
      request_key: 'secret-borrower',
    }).run()
    const borrowerId = await scalar('SELECT max(id) FROM borrowers')
    await insert('accounts', accountRow('borrower', 'zyxwv.secret@example.com', l1.id, borrowerId)).run()

    const res = await call('/api/lenders', { cookie: admin })
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.text()
    const noLoans = { activeLoans: 0, principalOutstandingCentavos: 0, overdueCentavos: 0 }
    expect(JSON.parse(body)).toEqual({
      asOf: manilaDate(clock),
      lenders: [
        { id: empty.lender.id, code: empty.lender.code, name: 'aaa first', email: 'new@example.com', status: 'active', borrowerCount: 0, totals: noLoans },
        { id: l2.id, code: 'BUKAS4', name: 'Lender BUKAS4', email: 'bukas4@example.com', status: 'active', borrowerCount: 1, totals: noLoans },
        { id: l1.id, code: 'TAMA23', name: 'Lender TAMA23', email: 'tama23@example.com', status: 'active', borrowerCount: 2, totals: noLoans },
      ],
    })
    const answers = [
      body,
      await (await post(`/api/lenders/${l1.id}/update`, { name: 'T', email: 'b.tama23@example.com' })).text(),
      await (await post(`/api/lenders/${l1.id}/suspend`)).text(),
      await (await post(`/api/lenders/${l1.id}/reactivate`)).text(),
      await (await post(`/api/lenders/${l1.id}/reset-password`)).text(),
    ]
    expect(JSON.stringify(answers)).not.toMatch(/Zyxwv|SECRET|Secret Street|zyxwv|0900|"Borrower"/i)
  })
})

describe('creating a lender', () => {
  it('writes the lender, its temporary login and one audit row', async () => {
    const data = await made({ name: '  Padded Name  ', email: '  Mixed.Case@Example.com ' })
    const { id, code: lenderCode } = data.lender
    expect(data.lender).toEqual({
      id,
      code: lenderCode,
      name: 'Padded Name',
      email: 'Mixed.Case@Example.com',
      status: 'active',
      borrowerCount: 0,
    })
    expect(lenderCode).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/)
    expect(data.temporaryPassword).toMatch(/^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/)
    expect(data.temporaryPasswordExpiresAt).toBe(clock + TEMP_PASSWORD_SECONDS)
    expect(await rows(`SELECT role, must_change_password, temp_expires_at, password_set_at, password_reset_at
                       FROM accounts WHERE lender_id = ${id}`)).toEqual([
      {
        role: 'lender',
        must_change_password: 1,
        temp_expires_at: clock + TEMP_PASSWORD_SECONDS,
        password_set_at: clock,
        password_reset_at: null,
      },
    ])
    expect(await audit()).toEqual([entry('lender.create', id)])
  })

  it('gives a password that works once shown, only to change it, for 7 days', async () => {
    const data = await made()
    const res = await signIn('new@example.com', data.temporaryPassword)
    expect(await res.json()).toEqual({ user: { role: 'lender', mustChangePassword: true } })
    expect(await code(call('/api/lender/self', { cookie: cookieOf(res) }))).toBe('password_change_required')
    clock += TEMP_PASSWORD_SECONDS
    expect(await code(signIn('new@example.com', data.temporaryPassword))).toBe('temp_password_expired')
    clock -= 1
    const again = await cookieFor('new@example.com', data.temporaryPassword)
    const changed = await call('/api/auth/change-password', {
      cookie: again,
      body: { currentPassword: data.temporaryPassword, newPassword: OTHER },
    })
    expect(await self(cookieOf(changed))).toEqual({
      lender: { name: 'New Lending', code: data.lender.code, status: 'active', passwordResetAt: null },
    })
  })

  it('never stores, logs or repeats the password', async () => {
    const data = await made()
    const seen = [await (await create()).text(), JSON.stringify(await list()), await everything()]
    for (const table of ['sessions', 'sign_in_throttle', 'borrowers']) {
      seen.push(JSON.stringify(await rows(`SELECT * FROM ${table}`)))
    }
    seen.push(JSON.stringify(logs))
    for (const text of seen) expect(text).not.toContain(data.temporaryPassword)
  })

  it('answers a repeated request key with the stored lender and no password', async () => {
    const first = await made()
    const before = await everything()
    for (const body of [{}, { name: 'Edited', email: 'edited@example.com' }, { email: 'admin@example.com' }]) {
      expect(await (await create(body)).json()).toEqual({ lender: first.lender, alreadyCreated: true })
    }
    expect(await everything()).toBe(before)
  })

  it('makes one lender from the same form sent twice at once', async () => {
    const answers = await Promise.all([create(), create()])
    const bodies = (await Promise.all(answers.map((r) => r.json()))) as CreateLenderResponse[]
    expect(answers.map((r) => r.status)).toEqual([200, 200])
    expect(bodies.map((b) => b.alreadyCreated).sort()).toEqual([false, true])
    expect(bodies[0]!.lender).toEqual(bodies[1]!.lender)
    expect(await count('lenders')).toBe(3)
    expect(await count('audit_log')).toBe(1)
  })

  it('gives one of two different forms with the same email email_taken', async () => {
    const answers = await Promise.all([create(), create({ requestKey: 'form-key-2' })])
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409])
    expect(await count('lenders')).toBe(3)
    expect(await count('audit_log')).toBe(1)
  })

  /** Makes the next lender code draw (12 random bytes) give AAAAAA. */
  function nextCodeIsAllA(times: number) {
    const real = crypto.getRandomValues.bind(crypto)
    let left = times
    vi.spyOn(crypto, 'getRandomValues').mockImplementation(((array: Uint8Array) => {
      if (array.length === 12 && left > 0) {
        left--
        return array
      }
      return real(array)
    }) as typeof crypto.getRandomValues)
  }

  it('draws another code when one is taken', async () => {
    await insert('lenders', { code: 'AAAAAA', name: 'Has the code', request_key: 'all-a-lender' }).run()
    nextCodeIsAllA(3)
    const data = await made()
    expect(data.lender.code).not.toBe('AAAAAA')
    expect(await count('audit_log')).toBe(1)
  })

  it('gives up with a plain error, storing nothing, if every code is taken', async () => {
    await insert('lenders', { code: 'AAAAAA', name: 'Has the code', request_key: 'all-a-lender' }).run()
    const before = await everything()
    nextCodeIsAllA(1000)
    const res = await create()
    expect(res.status).toBe(500)
    expect(await code(res)).toBe('internal_error')
    expect(await everything()).toBe(before)
  })

  it.each(['accounts', 'audit_log'])('leaves nothing when the %s insert fails', async (table) => {
    await sql(`CREATE TRIGGER test_fail BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'test'); END`).run()
    const before = await everything()
    const res = await create()
    expect(res.status).toBe(500)
    expect(await everything()).toBe(before)
  })

  it.each([
    ['', 'invalid_name'],
    ['   ', 'invalid_name'],
    ['a\tb', 'invalid_name'],
    ['a\nb', 'invalid_name'],
    ['a\u0000b', 'invalid_name'],
    ['a\u007Fb', 'invalid_name'],
    ['a\uD800b', 'invalid_name'],
    ['\u200B', 'invalid_name'],
    ['\u00AD', 'invalid_name'],
    ['\u200B \u200D\u2060', 'invalid_name'],
    ['\u3164', 'invalid_name'],
    ['\u2800', 'invalid_name'],
    ['\u0301', 'invalid_name'],
    ['\u202Eabc', 'invalid_name'],
    ['a\u2066b', 'invalid_name'],
    ['abc\u200F', 'invalid_name'],
    ['\u{1F468}\u200D\u{1F469}\u200D\u{1F467}', undefined],
    ['Jos\u0065\u0301 & Co.', undefined],
    ['x'.repeat(101), 'invalid_name'],
    ['\u{1F600}'.repeat(101), 'invalid_name'],
    ['x', undefined],
    ['x'.repeat(100), undefined],
    ['\u{1F600}'.repeat(100), undefined],
    ['Lender TAMA23', undefined],
    ["O'Brien; DROP TABLE lenders", undefined],
  ])('checks the name %j on create and update', async (name, error) => {
    for (const res of [await create({ name }), await post(`/api/lenders/${l1.id}/update`, { name, email: 'tama23@example.com' })]) {
      expect(res.status).toBe(error ? 400 : 200)
      if (error) expect(await code(res)).toBe(error)
      else expect(((await res.json()) as { lender: LenderSummary }).lender.name).toBe(name)
    }
  })

  it.each([
    ['abc\u202Edef', 'Remove hidden text-direction characters from the name.'],
    ['\u200F', 'Remove hidden text-direction characters from the name.'],
    ['\u200B', 'Enter a name of 1 to 100 characters that can be seen.'],
  ])('words the refusal of the name %j to fit', async (name, message) => {
    for (const res of [await create({ name }), await post(`/api/lenders/${l1.id}/update`, { name, email: 'tama23@example.com' })]) {
      expect(await res.json()).toEqual({ error: { code: 'invalid_name', message } })
    }
  })

  it.each([
    '',
    'nobody',
    'a@',
    '@b',
    'a b@example.com',
    'tamá@example.com',
    'a.\u212Aa@example.com',
    `${'a'.repeat(243)}@example.com`,
  ])('refuses the email %j', async (email) => {
    const before = await everything()
    for (const res of [await create({ email }), await post(`/api/lenders/${l1.id}/update`, { name: 'T', email })]) {
      expect([res.status, await code(res)]).toEqual([400, 'invalid_email'])
    }
    expect(await everything()).toBe(before)
  })

  it('takes 254 characters and a borrower’s email, but no lender’s or the admin’s', async () => {
    for (const email of ['tama23@example.com', 'TAMA23@Example.COM', 'Admin@example.com']) {
      const res = await create({ email })
      expect([res.status, await code(res)]).toEqual([409, 'email_taken'])
    }
    expect(await count('lenders')).toBe(2)
    await made({ email: `${'a'.repeat(242)}@example.com` })
    await made({ email: 'b.tama23@example.com', requestKey: 'form-key-2' })
  })

  it.each(['1234567', 'x'.repeat(65), 'has a space', ''])('refuses the request key %j', async (requestKey) => {
    expect(await code(create({ requestKey }))).toBe('invalid_request')
    expect(await count('lenders')).toBe(2)
  })

  it('takes request keys of 8 and 64 characters', async () => {
    await made({ requestKey: '12345678' })
    await made({ requestKey: 'x'.repeat(64), email: 'long@example.com' })
  })

  it('fails closed without the secret', async () => {
    const before = await everything()
    for (const [path, body] of [
      ['/api/lenders', { name: 'X', email: 'x@example.com', requestKey: 'no-secret-key' }],
      [`/api/lenders/${l1.id}/reset-password`, undefined],
    ] as const) {
      const res = await call(path, { method: 'POST', body, cookie: admin, secret: null })
      expect([res.status, await code(res)]).toEqual([503, 'sign_in_unavailable'])
    }
    expect(await everything()).toBe(before)
  })
})

describe('editing a lender', () => {
  const update = (name: string, email: string) => post(`/api/lenders/${l1.id}/update`, { name, email })
  const change = (name: string, email: string, newName: string, newEmail: string) => ({
    ...entry('lender.update', l1.id),
    old_values: JSON.stringify({ name, email }),
    new_values: JSON.stringify({ name: newName, email: newEmail }),
  })

  it('saves a new name, keeps sessions and code, and audits old and new', async () => {
    const cookie = await cookieFor('tama23@example.com')
    const res = await update('Renamed', 'tama23@example.com')
    expect(await res.json()).toEqual({
      lender: { id: l1.id, code: 'TAMA23', name: 'Renamed', email: 'tama23@example.com', status: 'active', borrowerCount: 1 },
    })
    expect(await self(cookie)).toMatchObject({ lender: { name: 'Renamed', code: 'TAMA23' } })
    expect(await audit()).toEqual([
      change('Lender TAMA23', 'tama23@example.com', 'Renamed', 'tama23@example.com'),
    ])
  })

  it('ends only that lender’s sessions when the email changes', async () => {
    const own = await cookieFor('tama23@example.com')
    const others = [
      await cookieFor('bukas4@example.com'),
      await cookieFor('b.tama23@example.com', PASSWORD, 'TAMA23'),
      admin,
    ]
    expect((await update('Lender TAMA23', 'moved@example.com')).status).toBe(200)
    expect((await me(own)).status).toBe(401)
    for (const cookie of others) expect((await me(cookie)).status).toBe(200)
    expect((await signIn('tama23@example.com')).status).toBe(401)
    expect((await signIn('moved@example.com')).status).toBe(200)
  })

  it('writes nothing when nothing changes, and keeps sessions on a change of case', async () => {
    const cookie = await cookieFor('tama23@example.com')
    const before = await everything()
    expect((await update(' Lender TAMA23 ', 'tama23@example.com')).status).toBe(200)
    expect(await everything()).toBe(before)

    expect((await update('Lender TAMA23', 'Tama23@Example.com')).status).toBe(200)
    expect((await me(cookie)).status).toBe(200)
    expect((await list()).find((l) => l.id === l1.id)!.email).toBe('Tama23@Example.com')
    expect(await audit()).toEqual([
      change('Lender TAMA23', 'tama23@example.com', 'Lender TAMA23', 'Tama23@Example.com'),
    ])
  })

  it('saves neither field when the email is another account’s', async () => {
    const before = await everything()
    for (const email of ['bukas4@example.com', 'ADMIN@example.com']) {
      expect(await code(update('Half saved', email))).toBe('email_taken')
    }
    expect(await everything()).toBe(before)
  })

  it('gives one of two lenders moving to the same email email_taken', async () => {
    const answers = await Promise.all(
      [l1, l2].map((l) => post(`/api/lenders/${l.id}/update`, { name: 'Raced', email: 'same@example.com' })),
    )
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409])
    expect(await count('lenders', "name = 'Raced'")).toBe(1)
    expect(await count('audit_log')).toBe(1)
  })
})

describe('suspending and reactivating', () => {
  const suspend = () => post(`/api/lenders/${l1.id}/suspend`)
  const reactivate = () => post(`/api/lenders/${l1.id}/reactivate`)

  it('ends the lender’s sessions, locks it out, and gives it back with the same password', async () => {
    const cookie = await cookieFor('tama23@example.com')
    const other = await cookieFor('bukas4@example.com')
    expect(await (await suspend()).json()).toMatchObject({ lender: { id: l1.id, status: 'suspended' } })

    expect((await me(cookie)).status).toBe(401)
    expect((await me(other)).status).toBe(200)
    expect(await count('sessions', `account_id = ${l1.accountId}`)).toBe(0)
    expect(await code(signIn('tama23@example.com'))).toBe('lender_suspended')
    expect(await code(signIn('tama23@example.com', OTHER))).toBe('invalid_credentials')
    const change = await call('/api/auth/change-password', {
      cookie,
      body: { currentPassword: PASSWORD, newPassword: OTHER },
    })
    expect(change.status).toBe(401)

    expect(await (await reactivate()).json()).toMatchObject({ lender: { status: 'active' } })
    expect((await me(cookie)).status).toBe(401)
    expect((await signIn('tama23@example.com')).status).toBe(200)
    expect(await audit()).toEqual([entry('lender.suspend', l1.id), entry('lender.reactivate', l1.id)])
  })

  it('leaves its borrowers able to sign in and change their password', async () => {
    await suspend()
    const cookie = await cookieFor('b.tama23@example.com', PASSWORD, 'TAMA23')
    expect(await (await me(cookie)).json()).toMatchObject({ user: { role: 'borrower' } })
    const change = await call('/api/auth/change-password', {
      cookie,
      body: { currentPassword: PASSWORD, newPassword: OTHER },
    })
    expect(change.status).toBe(200)
  })

  it('succeeds when repeated, one after the other or at once, with one audit row each', async () => {
    for (const res of [await suspend(), await suspend(), ...(await Promise.all([suspend(), suspend()]))]) {
      expect(res.status).toBe(200)
    }
    for (const res of [...(await Promise.all([reactivate(), reactivate()])), await reactivate()]) {
      expect(res.status).toBe(200)
    }
    expect(await audit()).toEqual([entry('lender.suspend', l1.id), entry('lender.reactivate', l1.id)])
  })
})

describe('a new temporary password for a lender', () => {
  const resetPassword = async (lender = l1) => {
    const res = await post(`/api/lenders/${lender.id}/reset-password`)
    expect(res.status).toBe(200)
    return (await res.json()) as ResetLenderPasswordResponse
  }
  const accounts = (where: string) => rows(`SELECT * FROM accounts WHERE ${where} ORDER BY id`)

  it('replaces the password, ends the sessions, and is recorded where the lender sees it', async () => {
    const cookie = await cookieFor('tama23@example.com')
    const others = await accounts(`id <> ${l1.accountId}`)
    clock += 60
    const data = await resetPassword()

    expect(data).toMatchObject({
      lender: { id: l1.id, status: 'active' },
      temporaryPasswordExpiresAt: clock + TEMP_PASSWORD_SECONDS,
    })
    expect((await me(cookie)).status).toBe(401)
    expect((await signIn('tama23@example.com')).status).toBe(401)
    expect(await accounts(`id <> ${l1.accountId}`)).toEqual(others)
    expect(await accounts(`id = ${l1.accountId}`)).toMatchObject([
      { must_change_password: 1, password_set_at: clock, password_reset_at: clock, temp_expires_at: clock + TEMP_PASSWORD_SECONDS },
    ])
    expect(await audit()).toEqual([entry('password.reset', l1.id, 'account', l1.accountId)])
    expect(JSON.stringify([logs, await everything()])).not.toContain(data.temporaryPassword)

    const temporary = await cookieFor('tama23@example.com', data.temporaryPassword)
    const resetAt = clock
    clock += 60
    const changed = await call('/api/auth/change-password', {
      cookie: temporary,
      body: { currentPassword: data.temporaryPassword, newPassword: OTHER },
    })
    expect(await self(cookieOf(changed))).toMatchObject({ lender: { passwordResetAt: resetAt } })
  })

  it('clears the lender’s account lockout and keeps the source counter', async () => {
    for (let i = 0; i < 5; i++) await signIn('TAMA23@example.com', 'wrong password')
    expect(await code(signIn('tama23@example.com'))).toBe('locked')
    const sources = await rows("SELECT * FROM sign_in_throttle WHERE kind = 'source'")

    const data = await resetPassword()

    expect(await count('sign_in_throttle', "kind = 'account'")).toBe(0)
    expect(await rows("SELECT * FROM sign_in_throttle WHERE kind = 'source'")).toEqual(sources)
    expect((await signIn('tama23@example.com', data.temporaryPassword)).status).toBe(200)
  })

  it('works on a suspended lender, which stays suspended and locked out', async () => {
    await post(`/api/lenders/${l1.id}/suspend`)
    const data = await resetPassword()
    expect(data.lender.status).toBe('suspended')
    expect(await code(signIn('tama23@example.com', data.temporaryPassword))).toBe('lender_suspended')
    const edit = await post(`/api/lenders/${l1.id}/update`, { name: 'Still shut', email: 'shut@example.com' })
    expect(await edit.json()).toMatchObject({ lender: { name: 'Still shut', status: 'suspended' } })
  })

  it('lets only the last of two resets sign in, and audits both', async () => {
    const first = await resetPassword()
    const second = await resetPassword()
    expect((await signIn('tama23@example.com', first.temporaryPassword)).status).toBe(401)
    expect((await signIn('tama23@example.com', second.temporaryPassword)).status).toBe(200)

    const both = await Promise.all([resetPassword(), resetPassword()])
    const statuses = []
    for (const data of both) statuses.push((await signIn('tama23@example.com', data.temporaryPassword)).status)
    expect(statuses.sort()).toEqual([200, 401])
    expect(await count('audit_log', "action = 'password.reset'")).toBe(4)
  })
})

describe('lender.self', () => {
  it('gives each lender its own record only', async () => {
    for (const lenderCode of ['TAMA23', 'BUKAS4']) {
      const cookie = await cookieFor(`${lenderCode.toLowerCase()}@example.com`)
      const res = await call(`/api/lender/self?id=${l2.id}&lenderId=${l1.id}`, { cookie })
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(await res.json()).toEqual({
        lender: { name: `Lender ${lenderCode}`, code: lenderCode, status: 'active', passwordResetAt: null },
      })
    }
    expect(await code(call('/api/lender/self', { cookie: admin }))).toBe('forbidden')
  })
})
