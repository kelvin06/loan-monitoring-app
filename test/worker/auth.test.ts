// Sign-in, sessions, lockout and password change (docs/data-model.md, "Sign-in and passwords").
import { applyD1Migrations, env, reset, SELF } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/worker/app'
import {
  HASH_ALGORITHM,
  hashPassword,
  newPasswordHash,
  sha256Hex,
  TEMP_PASSWORD_SECONDS,
} from '../../src/worker/credentials.mjs'
import { changeOwnPassword, createSession } from '../../src/worker/data'
import { sourceOf } from '../../src/worker/lockout'
import { accountRow, insert, makeLender, makeEvent, makeLoan, now, scalar, sql, type Lender } from './seed'

const origin = 'http://app.test'
const PASSWORD = 'correct horse battery'
const OTHER = 'another fine password'

let clock: number
let l1: Lender
let l2: Lender
let adminId: number
let logs: unknown[][]

const app = createApp({ now: () => clock })

async function setPassword(accountId: number, password: string, options: { temporary?: boolean; setAt?: number } = {}) {
  const stored = await newPasswordHash(env.APP_SECRET, password)
  const setAt = options.setAt ?? clock
  await sql(
    `UPDATE accounts SET password_hash = ?, password_salt = ?, hash_algorithm = ?, hash_cost = ?,
       must_change_password = ?, temp_expires_at = ?, password_set_at = ? WHERE id = ?`,
    stored.hash,
    stored.salt,
    stored.algorithm,
    stored.cost,
    options.temporary ? 1 : 0,
    options.temporary ? setAt + TEMP_PASSWORD_SECONDS : null,
    setAt,
    accountId,
  ).run()
}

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
})
afterEach(() => vi.restoreAllMocks())

interface Call {
  method?: string
  body?: unknown
  rawBody?: string
  cookie?: string
  /** null leaves the header out. */
  origin?: string | null
  headers?: Record<string, string>
  secret?: string | null
}

function call(path: string, options: Call = {}) {
  const method = options.method ?? (options.body !== undefined || options.rawBody !== undefined ? 'POST' : 'GET')
  const headers: Record<string, string> = { ...options.headers }
  if (method !== 'GET' && options.origin !== null) headers.Origin = options.origin ?? origin
  if (options.cookie) headers.Cookie = options.cookie
  let body = options.rawBody
  if (options.body !== undefined) body = JSON.stringify(options.body)
  if (body !== undefined) headers['Content-Type'] ??= 'application/json'
  const bindings =
    options.secret === undefined ? env : { DB: env.DB, APP_SECRET: options.secret ?? undefined }
  return app.request(`${origin}${path}`, { method, headers, body }, bindings)
}

const signIn = (email: string, password = PASSWORD, lenderCode?: string, options: Call = {}) =>
  call('/api/auth/sign-in', { ...options, body: { email, password, lenderCode } })

const change = (cookie: string, currentPassword: string, newPassword: string, options: Call = {}) =>
  call('/api/auth/change-password', { ...options, cookie, body: { currentPassword, newPassword } })

const signOut = (cookie?: string) => call('/api/auth/sign-out', { method: 'POST', cookie })

const cookieOf = (res: Response) => res.headers.get('set-cookie')!.split(';')[0]!

async function cookieFor(email: string, code?: string, password = PASSWORD) {
  const res = await signIn(email, password, code)
  expect(res.status).toBe(200)
  return cookieOf(res)
}

async function code(res: Response | Promise<Response>) {
  const body = (await (await res).json()) as { error?: { code: string } }
  return body.error?.code
}

const me = (cookie?: string) => call('/api/auth/me', { cookie })
const count = (table: string, where = '1') => scalar(`SELECT count(*) FROM ${table} WHERE ${where}`)
const accountRowOf = (id: number) => sql('SELECT * FROM accounts WHERE id = ?', id).first<Record<string, unknown>>()
const suspend = (id: number) => sql("UPDATE lenders SET status = 'suspended' WHERE id = ?", id).run()
const hashRuns = () => vi.spyOn(crypto.subtle, 'deriveBits')

describe('signing in', () => {
  it('signs in the admin and a lender without a lender code', async () => {
    const admin = await signIn('admin@example.com')
    expect(admin.status).toBe(200)
    expect(await admin.json()).toEqual({
      user: { role: 'admin', mustChangePassword: false, email: 'admin@example.com' },
    })

    const lender = await signIn('tama23@example.com', PASSWORD, '')
    expect(await lender.json()).toEqual({
      user: {
        role: 'lender',
        mustChangePassword: false,
        email: 'tama23@example.com',
        lenderName: 'Lender TAMA23',
        lenderCode: 'TAMA23',
      },
    })
  })

  it('opens only the record of the lender whose code is given', async () => {
    const at = clock
    for (const lender of [l1, l2]) {
      await insert('borrowers', {
        lender_id: lender.id,
        name: `Shared ${lender.id}`,
        mobile: '0900',
        request_key: `shared-${lender.id}-key`,
      }).run()
      const borrowerId = await scalar('SELECT max(id) FROM borrowers')
      await insert('accounts', accountRow('borrower', 'same@example.com', lender.id, borrowerId)).run()
      await setPassword(await scalar('SELECT max(id) FROM accounts'), PASSWORD, { setAt: at })
    }

    for (const [lender, lenderCode] of [
      [l1, 'TAMA23'],
      [l2, 'BUKAS4'],
    ] as const) {
      const res = await signIn('same@example.com', PASSWORD, lenderCode)
      expect(await res.json()).toEqual({
        user: {
          role: 'borrower',
          mustChangePassword: false,
          email: 'same@example.com',
          name: `Shared ${lender.id}`,
          lenderName: `Lender ${lenderCode}`,
        },
      })
    }

    expect(await code(signIn('same@example.com'))).toBe('invalid_credentials')
    expect(await code(signIn('tama23@example.com', PASSWORD, 'TAMA23'))).toBe('invalid_credentials')
    expect(await code(signIn('b.tama23@example.com', PASSWORD, 'BUKAS4'))).toBe('invalid_credentials')
  })

  it('ignores case and surrounding spaces in the code and email', async () => {
    expect((await signIn('  B.Tama23@Example.COM ', PASSWORD, ' tama23 ')).status).toBe(200)
  })

  it.each([
    ['a non-ASCII email', 'tamá23@example.com', ''],
    ['a letter that lower-cases into ASCII', 'b.ta\u212Aa@example.com', ''],
    ['an inner space', 'tama23 @example.com', ''],
    ['a non-ASCII code', 'b.tama23@example.com', 'TAM\u00C423'],
    ['a code that is not six characters', 'b.tama23@example.com', 'x'.repeat(500)],
    ['quotes', "' OR 1=1 --@example.com", "' OR '1'='1"],
  ])('gives the usual answer for %s', async (_case, email, lenderCode) => {
    const res = await signIn(email, PASSWORD, lenderCode)
    expect(res.status).toBe(401)
    expect(await code(res)).toBe('invalid_credentials')
  })

  it('answers an unknown account like a wrong password, with the same hashing work', async () => {
    const spy = hashRuns()
    const seen = []
    for (const attempt of [
      () => signIn('tama23@example.com', OTHER),
      () => signIn('nobody@example.com', OTHER),
      () => signIn('b.tama23@example.com', OTHER, 'ZZZZZZ'),
      () => signIn('nobody@example.com', OTHER, 'TAMA23'),
    ]) {
      spy.mockClear()
      const res = await attempt()
      seen.push({
        status: res.status,
        headers: [...res.headers],
        body: await res.text(),
        iterations: spy.mock.calls.map((c) => (c[0] as unknown as { iterations: number }).iterations),
      })
    }
    expect(seen[0]!.status).toBe(401)
    expect(seen[0]!.iterations).toEqual([100000])
    for (const other of seen.slice(1)) expect(other).toEqual(seen[0])
  })

  it('stores PBKDF2 with a random salt, the peppered scheme and the cost, and uses the stored cost', async () => {
    const row = (await accountRowOf(l1.accountId))!
    expect(row.hash_algorithm).toBe(HASH_ALGORITHM)
    expect(row.hash_cost).toBe(100000)
    expect(row.password_salt).toMatch(/^[0-9a-f]{32}$/)
    expect(row.password_salt).not.toBe((await accountRowOf(l2.accountId))!.password_salt)
    expect(row.password_hash).toBe(
      await hashPassword(env.APP_SECRET, PASSWORD, row.password_salt as string, 100000),
    )

    const cheaper = await hashPassword(env.APP_SECRET, OTHER, row.password_salt as string, 1000)
    await sql('UPDATE accounts SET password_hash = ?, hash_cost = 1000 WHERE id = ?', cheaper, l1.accountId).run()
    expect((await signIn('tama23@example.com', OTHER)).status).toBe(200)
  })

  it('does not match a password under another secret', async () => {
    const res = await signIn('tama23@example.com', PASSWORD, '', { secret: 'a-different-fake-value-of-enough-length' })
    expect(await code(res)).toBe('invalid_credentials')
  })

  it.each([
    ['missing', null],
    ['empty', ''],
    ['too short', 'x'.repeat(31)],
  ])('fails closed when the secret is %s', async (_case, secret) => {
    const cookie = await cookieFor('tama23@example.com')
    const sessions = await count('sessions')
    for (const res of [
      await signIn('tama23@example.com', PASSWORD, '', { secret }),
      await change(cookie, PASSWORD, OTHER, { secret }),
    ]) {
      expect(res.status).toBe(503)
      expect(await code(res)).toBe('sign_in_unavailable')
    }
    expect(await count('sign_in_throttle')).toBe(0)
    expect(await count('sessions')).toBe(sessions)
    const logged = logs.flat().join(' ')
    expect(logged).toContain('APP_SECRET is missing or shorter than 32')
    if (secret) expect(logged).not.toContain(secret)
  })

  it('works through the Worker itself', async () => {
    const res = await SELF.fetch(`${origin}/api/auth/sign-in`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'tama23@example.com', password: PASSWORD }),
    })
    expect(res.status).toBe(200)
    const signedIn = await SELF.fetch(`${origin}/api/auth/me`, { headers: { Cookie: cookieOf(res) } })
    expect(signedIn.status).toBe(200)
  })
})

describe('sessions', () => {
  it('sets a locked-down cookie and stores only its hash', async () => {
    const res = await signIn('tama23@example.com')
    const header = res.headers.get('set-cookie')!
    expect(header).toMatch(/^__Host-session=[A-Za-z0-9_-]{43};/)
    for (const part of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=43200']) {
      expect(header).toContain(part)
    }
    expect(header).not.toMatch(/Domain/i)

    const token = cookieOf(res).split('=')[1]!
    expect(await scalar('SELECT token_hash FROM sessions')).toBe(await sha256Hex(token))
    expect(await cookieFor('tama23@example.com')).not.toBe(cookieOf(res))
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.text()).not.toContain(token)
  })

  it('refuses a missing, forged, shortened or signed-out cookie the same way', async () => {
    const cookie = await cookieFor('tama23@example.com')
    await signOut(cookie)
    const answers = []
    for (const sent of [undefined, `__Host-session=${'A'.repeat(43)}`, cookie.slice(0, -1), '__Host-session=', cookie]) {
      const res = await me(sent)
      answers.push([res.status, await res.text()])
    }
    expect(answers[0]![0]).toBe(401)
    for (const answer of answers) expect(answer).toEqual(answers[0])
  })

  it('ends 12 hours after sign-in, however much it is used', async () => {
    const start = clock
    const cookie = await cookieFor('tama23@example.com')
    clock = start + 12 * 3600 - 1
    expect((await me(cookie)).status).toBe(200)
    clock = start + 12 * 3600
    expect((await me(cookie)).status).toBe(401)
  })

  it('removes the account’s expired sessions at the next sign-in', async () => {
    await cookieFor('tama23@example.com')
    clock += 13 * 3600
    await cookieFor('tama23@example.com')
    expect(await count('sessions')).toBe(1)
  })

  it('signs out this session only, clears the cookie, and may be repeated', async () => {
    const first = await cookieFor('tama23@example.com')
    const second = await cookieFor('tama23@example.com')
    for (const cookie of [first, first, undefined]) {
      const res = await signOut(cookie)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ ok: true })
      expect(res.headers.get('set-cookie')).toMatch(/^__Host-session=;.*Max-Age=0/)
    }
    expect((await me(first)).status).toBe(401)
    expect((await me(second)).status).toBe(200)
  })
})

describe('suspended lender', () => {
  it('is told only after the right password, and its sessions end', async () => {
    const cookie = await cookieFor('tama23@example.com')
    await suspend(l1.id)

    expect((await me(cookie)).status).toBe(401)
    expect(await code(signIn('tama23@example.com', OTHER))).toBe('invalid_credentials')
    const res = await signIn('tama23@example.com')
    expect(res.status).toBe(403)
    expect(await code(res)).toBe('lender_suspended')
    expect(await count('sessions')).toBe(0)
    expect(res.headers.get('set-cookie')).toBeNull()
  })

  it('leaves its borrowers able to sign in, change their password and sign out', async () => {
    await setPassword(l1.borrowerAccountId, PASSWORD, { temporary: true })
    await suspend(l1.id)

    const temporary = await cookieFor('b.tama23@example.com', 'TAMA23')
    const changed = await change(temporary, PASSWORD, OTHER)
    expect(changed.status).toBe(200)
    expect((await me(cookieOf(changed))).status).toBe(200)
    expect((await signOut(cookieOf(changed))).status).toBe(200)
  })
})

describe('temporary password', () => {
  beforeEach(() => setPassword(l1.borrowerAccountId, PASSWORD, { temporary: true }))

  it('allows only the role until it is changed, then clears the flag', async () => {
    const res = await signIn('b.tama23@example.com', PASSWORD, 'TAMA23')
    const only = { user: { role: 'borrower', mustChangePassword: true } }
    expect(await res.json()).toEqual(only)
    expect(await (await me(cookieOf(res))).json()).toEqual(only)

    clock += 5
    const changed = await change(cookieOf(res), PASSWORD, OTHER)
    expect(await changed.json()).toMatchObject({ user: { mustChangePassword: false, name: 'Borrower' } })
    expect(await accountRowOf(l1.borrowerAccountId)).toMatchObject({
      must_change_password: 0,
      temp_expires_at: null,
      password_set_at: clock,
      password_reset_at: null,
    })
    expect((await signIn('b.tama23@example.com', OTHER, 'TAMA23')).status).toBe(200)
  })

  it('says it has expired only to someone who knows it, and opens no session', async () => {
    await setPassword(l1.borrowerAccountId, PASSWORD, { temporary: true, setAt: clock - TEMP_PASSWORD_SECONDS })
    expect(await code(signIn('b.tama23@example.com', OTHER, 'TAMA23'))).toBe('invalid_credentials')
    const res = await signIn('b.tama23@example.com', PASSWORD, 'TAMA23')
    expect(res.status).toBe(403)
    expect(await code(res)).toBe('temp_password_expired')
    expect(await count('sessions')).toBe(0)
  })

  it('takes its session with it when it expires', async () => {
    await setPassword(l1.borrowerAccountId, PASSWORD, {
      temporary: true,
      setAt: clock - TEMP_PASSWORD_SECONDS + 60,
    })
    const res = await signIn('b.tama23@example.com', PASSWORD, 'TAMA23')
    expect(res.headers.get('set-cookie')).toContain('Max-Age=60;')
    clock += 60
    expect((await me(cookieOf(res))).status).toBe(401)
    expect((await change(cookieOf(res), PASSWORD, OTHER)).status).toBe(401)
  })
})

describe('changing the password', () => {
  let cookie: string
  beforeEach(async () => {
    cookie = await cookieFor('tama23@example.com')
  })

  it('ends every session of the account and starts one new one', async () => {
    const second = await cookieFor('tama23@example.com')
    const res = await change(cookie, PASSWORD, OTHER)
    expect(res.status).toBe(200)
    expect((await me(cookie)).status).toBe(401)
    expect((await me(second)).status).toBe(401)
    expect((await me(cookieOf(res))).status).toBe(200)
    expect(await count('sessions', `account_id = ${l1.accountId}`)).toBe(1)
  })

  it.each([
    [9, 400],
    [10, 200],
    [128, 200],
    [129, 400],
  ])('takes a new password of %i characters: %i', async (length, status) => {
    const res = await change(cookie, PASSWORD, 'é'.repeat(length))
    expect(res.status).toBe(status)
    if (status === 400) expect(await code(res)).toBe('password_length')
  })

  it('counts characters, not UTF-16 units, and does not trim', async () => {
    expect(await code(change(cookie, PASSWORD, '\u{1F600}'.repeat(9)))).toBe('password_length')
    const padded = '   eight   '
    expect((await change(cookie, PASSWORD, padded)).status).toBe(200)
    expect((await signIn('tama23@example.com', padded)).status).toBe(200)
    expect((await signIn('tama23@example.com', padded.trim())).status).toBe(401)
  })

  it('needs the current password, and wrong ones count toward the lockout', async () => {
    for (let i = 0; i < 5; i++) expect(await code(change(cookie, 'wrong password', OTHER))).toBe('wrong_password')
    expect(await code(change(cookie, PASSWORD, OTHER))).toBe('locked')
    expect(await code(signIn('tama23@example.com'))).toBe('locked')
    expect(await count('audit_log', "action = 'password.change'")).toBe(0)
  })

  it('refuses a missing current password', async () => {
    const res = await call('/api/auth/change-password', { cookie, body: { newPassword: OTHER } })
    expect(await code(res)).toBe('invalid_request')
  })

  it('refuses the current password as the new one', async () => {
    expect(await code(change(cookie, PASSWORD, PASSWORD))).toBe('password_unchanged')
    expect((await me(cookie)).status).toBe(200)
  })

  it('writes one audit entry without values', async () => {
    await change(cookie, PASSWORD, OTHER)
    await change(await cookieFor('admin@example.com'), PASSWORD, OTHER)
    const rows = await sql(
      `SELECT actor_account_id, action, lender_id, record_type, record_id, old_values, new_values
       FROM audit_log ORDER BY id`,
    ).all()
    const entry = (id: number, lender: number | null, type: string) => ({
      actor_account_id: id,
      action: 'password.change',
      lender_id: lender,
      record_type: type,
      record_id: id,
      old_values: null,
      new_values: null,
    })
    expect(rows.results).toEqual([entry(l1.accountId, l1.id, 'account'), entry(adminId, null, 'admin')])
  })
})

describe('a password replaced while it is being checked', () => {
  /** Replaces the account's password during the next PBKDF2 run, as an admin reset would. */
  function resetDuringNextHash() {
    const real = crypto.subtle.deriveBits.bind(crypto.subtle)
    const spy = hashRuns().mockImplementationOnce(async (...args) => {
      const bits = await real(...args)
      spy.mockRestore()
      await setPassword(l1.accountId, 'set by someone else', { temporary: true })
      return bits
    })
  }

  it('opens no session at sign-in', async () => {
    resetDuringNextHash()
    expect(await code(signIn('tama23@example.com'))).toBe('invalid_credentials')
    expect(await count('sessions')).toBe(0)
  })

  it('changes nothing and writes no audit entry', async () => {
    const cookie = await cookieFor('tama23@example.com')
    resetDuringNextHash()
    expect((await change(cookie, PASSWORD, OTHER)).status).toBe(401)
    expect(await count('sessions')).toBe(0)
    expect(await count('audit_log')).toBe(0)
    expect((await accountRowOf(l1.accountId))!.must_change_password).toBe(1)
  })

  it('is refused by the statements themselves', async () => {
    const stale = 'e'.repeat(64)
    const session = { tokenHash: '1'.repeat(64), now: clock, expiresAt: clock + 60 }
    expect(await createSession(env.DB, { ...session, accountId: l1.accountId, verifiedHash: stale })).toBeNull()
    const ctx = {
      accountId: l1.accountId,
      role: 'lender' as const,
      lenderId: l1.id,
      borrowerId: null,
      mustChangePassword: false,
    }
    const password = await newPasswordHash(env.APP_SECRET, OTHER)
    const changed = await changeOwnPassword(env.DB, ctx, {
      verifiedHash: stale,
      password,
      oldTokenHash: '2'.repeat(64),
      newTokenHash: '3'.repeat(64),
      now: clock,
      expiresAt: clock + 60,
    })
    expect(changed).toBeNull()
    expect(await count('audit_log')).toBe(0)
    expect(await count('sessions')).toBe(0)
  })
})

describe('lockout', () => {
  const fail = (email: string, lenderCode = '', source?: string) =>
    signIn(email, 'wrong password', lenderCode, source ? { headers: { 'CF-Connecting-IP': source } } : {})

  it.each(['tama23@example.com', 'nobody@example.com'])(
    'locks %s for 15 minutes after 5 failures',
    async (email) => {
      const start = clock
      for (let i = 0; i < 5; i++) expect(await code(fail(email))).toBe('invalid_credentials')
      const locked = await signIn(email)
      expect(locked.status).toBe(429)
      expect(await code(locked)).toBe('locked')

      clock = start + 15 * 60 - 1
      expect(await code(signIn(email))).toBe('locked')
      // Attempts while locked do not move the end of the lock.
      clock = start + 15 * 60
      const after = await code(signIn(email))
      expect(after).toBe(email.startsWith('tama') ? undefined : 'invalid_credentials')
    },
  )

  it('counts every spelling of a login together', async () => {
    for (const [email, lenderCode] of [
      ['b.tama23@example.com', 'TAMA23'],
      ['B.TAMA23@EXAMPLE.COM', 'tama23'],
      [' b.tama23@example.com ', ' Tama23 '],
      ['B.Tama23@Example.Com', 'TAMA23 '],
      ['b.tama23@example.com', 'tAmA23'],
    ] as const) {
      await fail(email, lenderCode)
    }
    expect(await code(signIn('b.tama23@example.com', PASSWORD, 'TAMA23'))).toBe('locked')
    // The same email is another login without the code.
    expect(await code(signIn('b.tama23@example.com', PASSWORD))).toBe('invalid_credentials')
  })

  it('starts again 15 minutes after the first failure, and after a success', async () => {
    for (let i = 0; i < 4; i++) await fail('tama23@example.com')
    clock += 15 * 60
    for (let i = 0; i < 4; i++) expect(await code(fail('tama23@example.com'))).toBe('invalid_credentials')
    expect((await signIn('tama23@example.com')).status).toBe(200)
    for (let i = 0; i < 4; i++) expect(await code(fail('tama23@example.com'))).toBe('invalid_credentials')
  })

  it('verifies at most 5 of 30 attempts sent at once', async () => {
    const spy = hashRuns()
    const codes = await Promise.all(Array.from({ length: 30 }, () => code(fail('tama23@example.com'))))
    expect(spy.mock.calls.length).toBe(5)
    expect(codes.filter((c) => c === 'invalid_credentials')).toHaveLength(5)
    expect(codes.filter((c) => c === 'locked')).toHaveLength(25)
    // Every attempt is on the source; the account stops counting once the source is locked too.
    expect(await scalar("SELECT failures FROM sign_in_throttle WHERE kind = 'source'")).toBe(30)
    expect(await scalar("SELECT failures FROM sign_in_throttle WHERE kind = 'account'")).toBe(20)
  })

  it('locks a source after 20 failures, which a success does not clear or add to', async () => {
    const source = '203.0.113.7'
    const from = { headers: { 'CF-Connecting-IP': source } }
    for (let i = 0; i < 19; i++) await fail(`nobody${i % 5}@example.com`, '', source)
    for (let i = 0; i < 3; i++) expect((await signIn('tama23@example.com', PASSWORD, '', from)).status).toBe(200)
    expect(await scalar("SELECT failures FROM sign_in_throttle WHERE kind = 'source'")).toBe(19)

    await fail('someone@example.com', '', source)
    expect(await code(signIn('tama23@example.com', PASSWORD, '', from))).toBe('locked')
    // Another source is not affected, and the locked one could not lock the account.
    expect(await code(fail('tama23@example.com', '', source))).toBe('locked')
    expect((await signIn('tama23@example.com', PASSWORD, '', { headers: { 'CF-Connecting-IP': '198.51.100.1' } })).status).toBe(200)

    clock += 15 * 60
    expect((await signIn('tama23@example.com', PASSWORD, '', from)).status).toBe(200)
  })

  it('counts a source over 15 minutes from its first failure', async () => {
    for (let i = 0; i < 19; i++) await fail(`n${i}@example.com`)
    clock += 15 * 60
    expect(await code(fail('late@example.com'))).toBe('invalid_credentials')
    expect((await signIn('tama23@example.com')).status).toBe(200)
  })

  it('stores only keyed hashes', async () => {
    await fail('tama23@example.com', '', '203.0.113.7')
    const rows = await sql('SELECT * FROM sign_in_throttle').all()
    expect(rows.results).toHaveLength(2)
    expect(JSON.stringify(rows.results)).not.toMatch(/tama|example|203\.0\.113/i)
    for (const row of rows.results) expect(row.key_hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('reads the source from CF-Connecting-IP only', async () => {
    const of = (headers: Record<string, string>) => sourceOf(new Headers(headers))
    expect(of({ 'X-Forwarded-For': '203.0.113.7', 'X-Real-IP': '203.0.113.8' })).toBe('unknown')
    expect(of({})).toBe('unknown')
    expect(of({ 'CF-Connecting-IP': 'not an address' })).toBe('unknown')
    expect(of({ 'CF-Connecting-IP': '203.0.113.7' })).toBe('203.0.113.7')
    expect(of({ 'CF-Connecting-IP': '::ffff:203.0.113.7' })).toBe('203.0.113.7')
    const block = of({ 'CF-Connecting-IP': '2001:db8:1:2::1' })
    expect(block).toBe('2001:db8:1:2::/64')
    expect(of({ 'CF-Connecting-IP': '2001:0DB8:0001:0002:ffff:ffff:ffff:ffff' })).toBe(block)
    expect(of({ 'CF-Connecting-IP': '2001:db8:1:3::1' })).not.toBe(block)
  })
})

describe('request checks', () => {
  it.each([
    ['missing', null],
    ['null', 'null'],
    ['another host', 'http://evil.test'],
    ['another port', 'http://app.test:8080'],
    ['another scheme', 'https://app.test'],
  ])('refuses every write with an Origin that is %s', async (_case, sent) => {
    const cookie = await cookieFor('tama23@example.com')
    const before = await accountRowOf(l1.accountId)
    for (const res of [
      await signIn('tama23@example.com', PASSWORD, '', { origin: sent }),
      await change(cookie, PASSWORD, OTHER, { origin: sent }),
      await call('/api/auth/sign-out', { method: 'POST', cookie, origin: sent }),
    ]) {
      expect(res.status).toBe(403)
      expect(await code(res)).toBe('forbidden_origin')
      expect(res.headers.get('set-cookie')).toBeNull()
      expect(res.headers.get('access-control-allow-origin')).toBeNull()
    }
    expect(await count('sessions')).toBe(1)
    expect(await accountRowOf(l1.accountId)).toEqual(before)
  })

  it.each([
    ['/api/auth/sign-in', 'POST'],
    ['/api/auth/sign-out', 'POST'],
    ['/api/auth/change-password', 'POST'],
  ])('writes nothing on GET %s', async (path, allow) => {
    const cookie = await cookieFor('tama23@example.com')
    const res = await call(path, { cookie })
    expect(res.status).toBe(405)
    expect(res.headers.get('allow')).toBe(allow)
    expect(await count('sessions')).toBe(1)
  })

  it.each([
    ['invalid JSON', { rawBody: '{"email":' }],
    ['an array', { body: [] }],
    ['null', { body: null }],
    ['a number for a field', { body: { email: 1, password: PASSWORD } }],
    ['an array for a field', { body: { email: ['a@b.c'], password: PASSWORD } }],
    ['an object for the code', { body: { email: 'a@b.c', password: PASSWORD, lenderCode: {} } }],
    ['no password', { body: { email: 'a@b.c' } }],
    ['a blank email', { body: { email: '  ', password: PASSWORD } }],
    ['a form', { rawBody: 'email=a%40b.c', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }],
    ['JSON sent as text', { rawBody: '{}', headers: { 'Content-Type': 'text/plain' } }],
  ])('answers 400 to %s', async (_case, options: Call) => {
    const res = await call('/api/auth/sign-in', options)
    expect(res.status).toBe(400)
    expect(await code(res)).toBe('invalid_request')
    expect(await count('sign_in_throttle')).toBe(0)
  })

  it('does not hash a huge body or a huge password', async () => {
    const spy = hashRuns()
    const huge = await signIn('tama23@example.com', 'x'.repeat(100_000))
    expect(huge.status).toBe(413)
    expect(await code(huge)).toBe('payload_too_large')
    expect(await code(signIn('tama23@example.com', 'x'.repeat(129)))).toBe('invalid_credentials')
    expect(spy).not.toHaveBeenCalled()
  })

  it('ignores a role or id sent with the request', async () => {
    const extra = { role: 'admin', lenderId: l2.id, accountId: adminId, borrowerId: l2.borrowerId }
    const res = await call('/api/auth/sign-in', {
      body: { ...extra, email: 'tama23@example.com', password: PASSWORD },
    })
    const changed = await call('/api/auth/change-password', {
      cookie: cookieOf(res),
      body: { ...extra, currentPassword: PASSWORD, newPassword: OTHER },
    })
    expect(await changed.json()).toMatchObject({ user: { role: 'lender', lenderCode: 'TAMA23' } })
    expect((await signIn('admin@example.com')).status).toBe(200)
  })

  it('puts no password, token or hash in logs or answers', async () => {
    const res = await signIn('tama23@example.com')
    const changed = await change(cookieOf(res), PASSWORD, OTHER)
    await signIn('tama23@example.com', 'wrong password')
    await change(cookieOf(changed), 'wrong password', PASSWORD)
    const row = (await accountRowOf(l1.accountId))!
    const bodies = [await res.text(), await changed.text(), await (await me(cookieOf(changed))).text()]
    const seen = JSON.stringify([logs, bodies])
    for (const secret of [PASSWORD, OTHER, env.APP_SECRET, row.password_hash, row.password_salt]) {
      expect(seen).not.toContain(secret as string)
    }
    expect(seen).not.toContain(cookieOf(changed).split('=')[1])
  })
})

// docs/data-model.md, "Isolation" point 4. A new route has to be added to this table.
describe('every route, as every caller', () => {
  type Caller = 'signedOut' | 'temporary' | 'admin' | 'lender' | 'otherLender' | 'borrower' | 'otherBorrower'
  const all = (status: number) =>
    ({
      signedOut: status,
      temporary: status,
      admin: status,
      lender: status,
      otherLender: status,
      borrower: status,
      otherBorrower: status,
    }) satisfies Record<Caller, number>
  const signedIn = { ...all(200), signedOut: 401 }
  const adminOnly = { ...all(403), signedOut: 401, admin: 200 }

  // Only the lender who owns the borrower; to the other lender it does not exist.
  const ownerOnly = { ...all(403), signedOut: 401, lender: 200, otherLender: 404 }
  const bothLenders = { ...all(403), signedOut: 401, lender: 200, otherLender: 200 }
  // A borrower's own: the other borrower has their own list, and none of the first one's loans.
  const anyBorrower = { ...all(403), signedOut: 401, borrower: 200, otherBorrower: 200 }
  const ownLoan = { ...all(403), signedOut: 401, borrower: 200, otherBorrower: 404 }
  const person = { name: 'Route Person', email: 'route@example.com', mobile: '09001234567', address: '' }
  const money = { date: '2026-01-15', amountCentavos: 100 }
  const loanTerms = {
    loanAmountCentavos: 1000000,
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

  const table: Record<string, { body?: unknown; expect: Record<Caller, number> }> = {
    'GET /api/health': { expect: all(200) },
    // Sign-in answers by what is typed, not by who is signed in.
    'POST /api/auth/sign-in': { body: { email: 'nobody@example.com', password: PASSWORD }, expect: all(401) },
    'POST /api/auth/sign-out': { expect: all(200) },
    'POST /api/auth/change-password': { body: { currentPassword: PASSWORD, newPassword: OTHER }, expect: signedIn },
    'GET /api/auth/me': { expect: signedIn },
    // ':id' is a third lender, so that acting on it leaves the callers signed in.
    'GET /api/lenders': { expect: adminOnly },
    'POST /api/lenders': {
      body: { name: 'Third', email: 'third@example.com', requestKey: 'route-table-key' },
      expect: adminOnly,
    },
    'POST /api/lenders/:id/update': { body: { name: 'Renamed', email: 'renamed@example.com' }, expect: adminOnly },
    'POST /api/lenders/:id/suspend': { expect: adminOnly },
    'POST /api/lenders/:id/reactivate': { expect: adminOnly },
    'POST /api/lenders/:id/reset-password': { expect: adminOnly },
    'GET /api/lender/self': {
      expect: bothLenders,
    },
    // ':id' is a borrower of the first lender who is none of the callers. Each lender searches and
    // creates among its own.
    'POST /api/borrowers/search': { body: {}, expect: bothLenders },
    'POST /api/borrowers': { body: { ...person, requestKey: 'route-table-key' }, expect: bothLenders },
    'GET /api/borrowers/:id': { expect: ownerOnly },
    'POST /api/borrowers/:id/update': { body: person, expect: ownerOnly },
    'POST /api/borrowers/:id/reset-password': { expect: ownerOnly },
    // Each lender reads and saves its own.
    'GET /api/settings': { expect: bothLenders },
    'POST /api/settings': {
      body: { method: 'flat', rateBp: 500, penaltyBp: 500, graceDays: 3, fees: [] },
      expect: bothLenders,
    },
    // ':id' under /borrowers is a borrower of the first lender; under /loans it is a loan of that borrower.
    'POST /api/borrowers/:id/loans/preview': { body: loanTerms, expect: ownerOnly },
    'POST /api/borrowers/:id/loans': { body: { ...loanTerms, requestKey: 'route-table-key' }, expect: ownerOnly },
    'POST /api/loans/search': { body: {}, expect: bothLenders },
    'GET /api/loans/:id': { expect: ownerOnly },
    'POST /api/loans/:id/cancel': { body: { reason: 'entered twice', requestKey: 'route-table-key' }, expect: ownerOnly },
    // A reverse route gets a payment on the loan first, as its ':entryId'; the others find none.
    'POST /api/loans/:id/payments/preview': { body: money, expect: ownerOnly },
    'POST /api/loans/:id/payments': { body: { ...money, seq: 0, requestKey: 'route-table-key' }, expect: ownerOnly },
    'POST /api/loans/:id/entries/:entryId/reverse/preview': { body: {}, expect: ownerOnly },
    'POST /api/loans/:id/entries/:entryId/reverse': {
      body: { seq: 1, requestKey: 'route-table-key' },
      expect: ownerOnly,
    },
    'GET /api/lender/due': { expect: bothLenders },
    // ':id' here is a loan of the caller called `borrower`.
    'GET /api/my/loans': { expect: anyBorrower },
    'GET /api/my/loans/:id': { expect: ownLoan },
  }

  // Hono registers middleware, the 405 answers and app.all() alike as ALL, so those are counted one by
  // one: a new one, on a new path or an old one, fails here until it is added.
  const every = [
    'ALL /*', // error catch-all
    'ALL /api/*', // Cache-Control
    'ALL /api/*', // Origin
    'ALL /api/*', // clock
    'ALL /api/health', // 405
    'ALL /api/auth/sign-in', // 405
    'ALL /api/auth/sign-out', // 405
    'ALL /api/auth/change-password', // 405
    'ALL /api/auth/me', // 405
    'ALL /api/lenders', // 405
    'ALL /api/lenders/:id/update', // 405
    'ALL /api/lenders/:id/suspend', // 405
    'ALL /api/lenders/:id/reactivate', // 405
    'ALL /api/lenders/:id/reset-password', // 405
    'ALL /api/lender/self', // 405
    'ALL /api/borrowers', // 405
    'ALL /api/borrowers/search', // 405
    'ALL /api/borrowers/:id', // 405
    'ALL /api/borrowers/:id/update', // 405
    'ALL /api/borrowers/:id/reset-password', // 405
    'ALL /api/settings', // 405
    'ALL /api/borrowers/:id/loans/preview', // 405
    'ALL /api/borrowers/:id/loans', // 405
    'ALL /api/loans/search', // 405
    'ALL /api/loans/:id', // 405
    'ALL /api/loans/:id/cancel', // 405
    'ALL /api/loans/:id/payments/preview', // 405
    'ALL /api/loans/:id/payments', // 405
    'ALL /api/loans/:id/entries/:entryId/reverse/preview', // 405
    'ALL /api/loans/:id/entries/:entryId/reverse', // 405
    'ALL /api/lender/due', // 405
    'ALL /api/my/loans', // 405
    'ALL /api/my/loans/:id', // 405
  ]

  const unlisted = (routes: { method: string; path: string }[]) => {
    const left = [...every]
    return routes
      .map((r) => `${r.method} ${r.path}`)
      .filter((route) => {
        if (!route.startsWith('ALL ')) return !(route in table)
        const at = left.indexOf(route)
        if (at >= 0) left.splice(at, 1)
        return at < 0
      })
  }

  it('lists exactly the routes the app has', () => {
    expect(unlisted(app.routes)).toEqual([])
    const registered = new Set(app.routes.map((r) => `${r.method} ${r.path}`))
    expect([...Object.keys(table), ...every].filter((route) => !registered.has(route))).toEqual([])
  })

  it.each(['/api/leak', '/api/auth/me', '/api/*'])('notices a route added with app.all on %s', (path) => {
    const changed = createApp()
    changed.all(path, (c) => c.json({}))
    expect(unlisted(changed.routes)).toEqual([`ALL ${path}`])
  })

  it.each(Object.keys(table))('%s', async (route) => {
    const [method, path] = route.split(' ') as [string, string]
    await insert('borrowers', { lender_id: l1.id, name: 'Second', mobile: '0900', request_key: 'second-borrower' }).run()
    const second = await scalar('SELECT max(id) FROM borrowers')
    await insert('accounts', accountRow('borrower', 'second@example.com', l1.id, second)).run()
    const secondAccount = await scalar('SELECT max(id) FROM accounts')
    await setPassword(secondAccount, PASSWORD)
    await insert('borrowers', { lender_id: l1.id, name: 'New', mobile: '0900', request_key: 'new-borrower' }).run()
    const fresh = await scalar('SELECT max(id) FROM borrowers')
    await insert('accounts', accountRow('borrower', 'new@example.com', l1.id, fresh)).run()
    await setPassword(await scalar('SELECT max(id) FROM accounts'), PASSWORD, { temporary: true })

    const third = await makeLender('THRD23')
    await insert('borrowers', { lender_id: l1.id, name: 'Target', mobile: '0900', request_key: 'target-borrower' }).run()
    const target = await scalar('SELECT max(id) FROM borrowers')
    await insert('accounts', accountRow('borrower', 'target@example.com', l1.id, target)).run()
    const loan = await makeLoan(l1, { borrowerId: target })
    const id = path.startsWith('/api/borrowers/')
      ? target
      : path.startsWith('/api/loans/')
        ? loan
        : path.startsWith('/api/my/')
          ? await makeLoan(l1)
          : third.id
    // Dated on the release date, so that a payment can still be dated that day.
    const entry = path.includes(':entryId') ? await makeEvent(l1, loan, { date: '2026-01-15' }) : 0
    const url = path.replace(':id', String(id)).replace(':entryId', String(entry))

    const callers: Record<Caller, () => Promise<string | undefined>> = {
      signedOut: async () => undefined,
      temporary: () => cookieFor('new@example.com', 'TAMA23'),
      admin: () => cookieFor('admin@example.com'),
      lender: () => cookieFor('tama23@example.com'),
      otherLender: () => cookieFor('bukas4@example.com'),
      borrower: () => cookieFor('b.tama23@example.com', 'TAMA23'),
      otherBorrower: () => cookieFor('second@example.com', 'TAMA23'),
    }
    for (const [caller, cookie] of Object.entries(callers) as [Caller, () => Promise<string | undefined>][]) {
      // A different unknown email each time, so that the callers do not lock it.
      const listed = table[route]!.body as object | undefined
      const body = listed && 'email' in listed ? { ...listed, email: `unknown.${caller}@example.com` } : listed
      const res = await call(url, { method, cookie: await cookie(), body })
      expect([caller, res.status]).toEqual([caller, table[route]!.expect[caller]])
    }
  })

  it('closes a protected route to a temporary password unless it says otherwise', async () => {
    const { requireSession } = await import('../../src/worker/middleware')
    const guarded = createApp({ now: () => clock })
    guarded.get('/api/later', requireSession(), (c) => c.json({ ok: true }))
    await setPassword(l1.accountId, PASSWORD, { temporary: true })
    const cookie = await cookieFor('tama23@example.com')
    const res = await guarded.request(`${origin}/api/later`, { headers: { Cookie: cookie } }, env)
    expect(res.status).toBe(403)
    expect(await code(res)).toBe('password_change_required')
  })
})
