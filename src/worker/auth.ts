// Sign-in, sessions and password change: the rules. HTTP is in routes/auth.ts, SQL in data.ts.
import type { ApiErrorCode, SessionUser } from '../shared/api'
import {
  HASH_ALGORITHM,
  HASH_COST,
  hashPassword,
  newPasswordHash,
  normaliseLogin,
  PASSWORD_MAX,
  PASSWORD_MIN,
  passwordLength,
  sameDigest,
  sha256Hex,
} from './credentials.mjs'
import {
  changeOwnPassword,
  createSession,
  deleteExpiredSessions,
  findBorrowerLogin,
  findSession,
  findStaffLogin,
  ownCredential,
  ownProfile,
  type Credential,
  type Ctx,
} from './data'
import { takeAttempt } from './lockout'

export const SESSION_SECONDS = 12 * 60 * 60

/** Salt of the hash that unknown accounts are checked against. Nothing matches it. */
const DUMMY_SALT = '5f0c9a1de7b34c28a6d1f4e902b7c853'

export interface Session {
  token: string
  maxAge: number
}

export type Outcome = { ok: true; user: SessionUser; session: Session } | { ok: false; code: ApiErrorCode }

const fail = (code: ApiErrorCode): Outcome => ({ ok: false, code })

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

/** The stored form of a cookie value, or null if it cannot be one of ours. */
export async function tokenHashOf(token: string | undefined): Promise<string | null> {
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? sha256Hex(token) : null
}

export async function sessionContext(db: D1Database, tokenHash: string, now: number): Promise<Ctx | null> {
  return findSession(db, tokenHash, now)
}

/** What the signed-in person is told about themselves. Nothing but the role while a password is temporary. */
export async function describeUser(db: D1Database, ctx: Ctx): Promise<SessionUser> {
  if (ctx.mustChangePassword) return { role: ctx.role, mustChangePassword: true }
  const profile = (await ownProfile(db, ctx))!
  const base = { mustChangePassword: false as const, email: profile.email }
  if (ctx.role === 'admin') return { ...base, role: 'admin' }
  if (ctx.role === 'lender') {
    return { ...base, role: 'lender', lenderName: profile.lender_name!, lenderCode: profile.lender_code! }
  }
  return { ...base, role: 'borrower', name: profile.borrower_name!, lenderName: profile.lender_name! }
}

/**
 * One PBKDF2 run whether or not there is an account, so an unknown email takes as long as a wrong
 * password and answers the same.
 */
async function passwordMatches(secret: string, password: string, account: Credential | null): Promise<boolean> {
  const known = account?.hash_algorithm === HASH_ALGORITHM
  if (account && !known) console.error('sign-in: an account uses a hash scheme this version does not know')
  const hash = await hashPassword(
    secret,
    password,
    known ? account.password_salt : DUMMY_SALT,
    known ? account.hash_cost : HASH_COST,
  )
  return known && sameDigest(hash, account.password_hash)
}

export async function signIn(
  db: D1Database,
  input: { secret: string; lenderCode: string; email: string; password: string; source: string; now: number },
): Promise<Outcome> {
  const { secret, password, now } = input
  // Too long to be anyone's password: refused before it is hashed, the same for every account.
  if (passwordLength(password) > PASSWORD_MAX) return fail('invalid_credentials')

  const succeeded = await takeAttempt(db, input)
  if (!succeeded) return fail('locked')

  // Checked before changing case: a few non-ASCII letters turn into ASCII ones when lowered or raised.
  const printable = /^[!-~]*$/
  const typed = { code: input.lenderCode.trim(), email: input.email.trim() }
  let account: Credential | null = null
  if (printable.test(typed.code) && printable.test(typed.email)) {
    const { code, email } = normaliseLogin(typed.code, typed.email)
    account = code ? await findBorrowerLogin(db, code, email) : await findStaffLogin(db, email)
  }

  if (!(await passwordMatches(secret, password, account)) || !account) return fail('invalid_credentials')
  await succeeded()

  // Said only to someone who knows the password.
  if (account.suspended) return fail('lender_suspended')
  if (account.temp_expires_at !== null && account.temp_expires_at <= now) return fail('temp_password_expired')

  await deleteExpiredSessions(db, account.id, now)
  const token = newToken()
  const tokenHash = await sha256Hex(token)
  const stored = await createSession(db, {
    accountId: account.id,
    verifiedHash: account.password_hash,
    tokenHash,
    now,
    expiresAt: now + SESSION_SECONDS,
  })
  // The password or the account changed while it was being checked.
  if (!stored) return fail('invalid_credentials')

  const ctx = (await findSession(db, tokenHash, now))!
  return { ok: true, user: await describeUser(db, ctx), session: { token, maxAge: stored.expiresAt - now } }
}

export async function changePassword(
  db: D1Database,
  ctx: Ctx,
  input: {
    secret: string
    tokenHash: string
    currentPassword: string
    newPassword: string
    source: string
    now: number
  },
): Promise<Outcome> {
  const { secret, currentPassword, newPassword, now } = input
  const length = passwordLength(newPassword)
  if (length < PASSWORD_MIN || length > PASSWORD_MAX) return fail('password_length')
  if (passwordLength(currentPassword) > PASSWORD_MAX) return fail('wrong_password')

  const account = await ownCredential(db, ctx)
  if (!account) return fail('unauthorized')

  // Wrong current passwords count toward the same lockout as sign-in.
  const succeeded = await takeAttempt(db, {
    secret,
    lenderCode: account.login_code,
    email: account.email,
    source: input.source,
    now,
  })
  if (!succeeded) return fail('locked')
  if (!(await passwordMatches(secret, currentPassword, account))) return fail('wrong_password')
  await succeeded()
  if (newPassword === currentPassword) return fail('password_unchanged')

  const token = newToken()
  const stored = await changeOwnPassword(db, ctx, {
    verifiedHash: account.password_hash,
    password: await newPasswordHash(secret, newPassword),
    oldTokenHash: input.tokenHash,
    newTokenHash: await sha256Hex(token),
    now,
    expiresAt: now + SESSION_SECONDS,
  })
  if (!stored) return fail('unauthorized')

  return {
    ok: true,
    user: await describeUser(db, { ...ctx, mustChangePassword: false }),
    session: { token, maxAge: stored.expiresAt - now },
  }
}
