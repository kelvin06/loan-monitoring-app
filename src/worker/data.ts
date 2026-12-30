// All SQL lives in this module (docs/data-model.md, "Isolation").
// Functions that read or write a lender's data take the session context first
// and scope by ctx.lenderId / ctx.borrowerId, never by an id from the request.
// The only functions without a context are the ones that run before there is one (sign-in, lockout,
// session lookup, sign-out).
import type { Role } from '../shared/api'
import type { PasswordHash } from './credentials.mjs'

/** Who is asking. Built from the session by the middleware, never from the request. */
export interface Ctx {
  accountId: number
  role: Role
  lenderId: number | null
  borrowerId: number | null
  mustChangePassword: boolean
}

/** Throws when D1 does not answer or the schema has not been applied. */
export async function pingDatabase(db: D1Database): Promise<void> {
  await db.prepare('SELECT 1 FROM lenders LIMIT 1').first()
}

/** What checking a password needs. */
export interface Credential {
  id: number
  password_hash: string
  password_salt: string
  hash_algorithm: string
  hash_cost: number
  temp_expires_at: number | null
  /** 1 for the account of a suspended lender (not for its borrowers). */
  suspended: number | null
}

const CREDENTIAL = `a.id, a.password_hash, a.password_salt, a.hash_algorithm, a.hash_cost, a.temp_expires_at,
  (a.role = 'lender' AND l.status = 'suspended') AS suspended`

/** A lender code opens borrower accounts only. */
export function findBorrowerLogin(db: D1Database, code: string, email: string): Promise<Credential | null> {
  return db
    .prepare(
      `SELECT ${CREDENTIAL} FROM accounts a JOIN lenders l ON l.id = a.lender_id
       WHERE l.code = ?1 AND a.email = ?2 AND a.role = 'borrower'`,
    )
    .bind(code, email)
    .first<Credential>()
}

/** No lender code: the admin or a lender. */
export function findStaffLogin(db: D1Database, email: string): Promise<Credential | null> {
  return db
    .prepare(
      `SELECT ${CREDENTIAL} FROM accounts a LEFT JOIN lenders l ON l.id = a.lender_id
       WHERE a.email = ?1 AND a.role IN ('admin', 'lender')`,
    )
    .bind(email)
    .first<Credential>()
}

interface NewSession {
  accountId: number
  /** The session is stored only while the account still has this hash. */
  verifiedHash: string
  tokenHash: string
  now: number
  expiresAt: number
}

/** It lasts until `expiresAt`, or until the temporary password expires if that is sooner. */
function insertSession(db: D1Database, s: NewSession) {
  return db
    .prepare(
      `INSERT INTO sessions (account_id, token_hash, created_at, expires_at)
       SELECT a.id, ?3, ?4, min(?5, coalesce(a.temp_expires_at, ?5))
       FROM accounts a LEFT JOIN lenders l ON l.id = a.lender_id
       WHERE a.id = ?1 AND a.password_hash = ?2
         AND (a.temp_expires_at IS NULL OR a.temp_expires_at > ?4)
         AND NOT (a.role = 'lender' AND l.status = 'suspended')
       RETURNING expires_at`,
    )
    .bind(s.accountId, s.verifiedHash, s.tokenHash, s.now, s.expiresAt)
}

/**
 * Stores a session for a password that was just verified. Answers null, storing nothing, if the
 * password has been replaced since, the temporary password has expired or the account is a suspended
 * lender's.
 */
export async function createSession(db: D1Database, session: NewSession): Promise<{ expiresAt: number } | null> {
  const row = await insertSession(db, session).first<{ expires_at: number }>()
  return row ? { expiresAt: row.expires_at } : null
}

export async function deleteExpiredSessions(db: D1Database, accountId: number, now: number): Promise<void> {
  await db.prepare('DELETE FROM sessions WHERE account_id = ?1 AND expires_at <= ?2').bind(accountId, now).run()
}

export async function deleteSession(db: D1Database, tokenHash: string): Promise<void> {
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?1').bind(tokenHash).run()
}

/** The context of a live session, or null: unknown, expired, or a suspended lender's own. */
export async function findSession(db: D1Database, tokenHash: string, now: number): Promise<Ctx | null> {
  const row = await db
    .prepare(
      `SELECT a.id, a.role, a.lender_id, a.borrower_id, a.must_change_password
       FROM sessions s
       JOIN accounts a ON a.id = s.account_id
       LEFT JOIN lenders l ON l.id = a.lender_id
       WHERE s.token_hash = ?1 AND s.expires_at > ?2
         AND (a.temp_expires_at IS NULL OR a.temp_expires_at > ?2)
         AND NOT (a.role = 'lender' AND l.status = 'suspended')`,
    )
    .bind(tokenHash, now)
    .first<{
      id: number
      role: Role
      lender_id: number | null
      borrower_id: number | null
      must_change_password: number
    }>()
  if (!row) return null
  return {
    accountId: row.id,
    role: row.role,
    lenderId: row.lender_id,
    borrowerId: row.borrower_id,
    mustChangePassword: row.must_change_password === 1,
  }
}

/** The signed-in person's own names. */
export function ownProfile(db: D1Database, ctx: Ctx) {
  return db
    .prepare(
      `SELECT a.email, l.name AS lender_name, l.code AS lender_code, b.name AS borrower_name
       FROM accounts a
       LEFT JOIN lenders l ON l.id = ?2
       LEFT JOIN borrowers b ON b.id = ?3 AND b.lender_id = ?2
       WHERE a.id = ?1`,
    )
    .bind(ctx.accountId, ctx.lenderId, ctx.borrowerId)
    .first<{ email: string; lender_name: string | null; lender_code: string | null; borrower_name: string | null }>()
}

/** The signed-in account's password columns, with what its lockout key is made of. */
export function ownCredential(db: D1Database, ctx: Ctx) {
  return db
    .prepare(
      `SELECT ${CREDENTIAL}, a.email, CASE WHEN a.role = 'borrower' THEN l.code ELSE '' END AS login_code
       FROM accounts a LEFT JOIN lenders l ON l.id = a.lender_id
       WHERE a.id = ?1`,
    )
    .bind(ctx.accountId)
    .first<Credential & { email: string; login_code: string }>()
}

/**
 * Replaces the signed-in account's password in one batch: the update (a trigger ends every session),
 * its audit row and a new session. All three do nothing if the password is no longer the one verified
 * or the session that asked is gone; the answer is then null.
 */
export async function changeOwnPassword(
  db: D1Database,
  ctx: Ctx,
  change: {
    verifiedHash: string
    password: PasswordHash
    oldTokenHash: string
    newTokenHash: string
    now: number
    expiresAt: number
  },
): Promise<{ expiresAt: number } | null> {
  const { password, now } = change
  const results = await db.batch<{ expires_at: number }>([
    db
      .prepare(
        `UPDATE accounts SET password_hash = ?3, password_salt = ?4, hash_algorithm = ?5, hash_cost = ?6,
           must_change_password = 0, temp_expires_at = NULL, password_set_at = ?7
         WHERE id = ?1 AND password_hash = ?2
           AND (temp_expires_at IS NULL OR temp_expires_at > ?7)
           AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?8 AND account_id = ?1 AND expires_at > ?7)`,
      )
      .bind(
        ctx.accountId,
        change.verifiedHash,
        password.hash,
        password.salt,
        password.algorithm,
        password.cost,
        now,
        change.oldTokenHash,
      ),
    // The new hash has a new random salt, so it is there only if the update above made it.
    db
      .prepare(
        `INSERT INTO audit_log (at, actor_account_id, action, lender_id, record_type, record_id)
         SELECT ?3, id, 'password.change', lender_id, CASE role WHEN 'admin' THEN 'admin' ELSE 'account' END, id
         FROM accounts WHERE id = ?1 AND password_hash = ?2`,
      )
      .bind(ctx.accountId, password.hash, now),
    insertSession(db, {
      accountId: ctx.accountId,
      verifiedHash: password.hash,
      tokenHash: change.newTokenHash,
      now,
      expiresAt: change.expiresAt,
    }),
  ])
  const session = results[2]?.results[0]
  return session ? { expiresAt: session.expires_at } : null
}

/**
 * Counts one attempt against a lockout key in a single statement, so attempts sent at the same moment
 * are all counted. The count starts again when a lock has run out, or `window` seconds after the first
 * attempt if there was no lock. Reaching `limit` sets the lock once; later attempts do not move it.
 */
export async function countAttempt(
  db: D1Database,
  attempt: { kind: 'account' | 'source'; keyHash: string; limit: number; window: number; now: number },
): Promise<{ failures: number; firstFailureAt: number }> {
  const stale = `(CASE WHEN locked_until IS NULL THEN first_failure_at + ?5 <= ?3 ELSE locked_until <= ?3 END)`
  const row = await db
    .prepare(
      `INSERT INTO sign_in_throttle (kind, key_hash, failures, first_failure_at, locked_until)
       VALUES (?1, ?2, 1, ?3, NULL)
       ON CONFLICT (kind, key_hash) DO UPDATE SET
         failures = CASE WHEN ${stale} THEN 1 ELSE failures + 1 END,
         first_failure_at = CASE WHEN ${stale} THEN ?3 ELSE first_failure_at END,
         locked_until = CASE WHEN ${stale} THEN NULL
                             WHEN locked_until IS NULL AND failures + 1 >= ?4 THEN ?3 + ?5
                             ELSE locked_until END
       RETURNING failures, first_failure_at`,
    )
    .bind(attempt.kind, attempt.keyHash, attempt.now, attempt.limit, attempt.window)
    .first<{ failures: number; first_failure_at: number }>()
  return { failures: row!.failures, firstFailureAt: row!.first_failure_at }
}

/**
 * After a correct password: forgets the account's failures, and takes back from the source only the
 * one attempt just counted.
 */
export async function forgiveAttempt(
  db: D1Database,
  attempt: { accountKey: string; sourceKey: string; sourceFirstFailureAt: number; sourceLimit: number },
): Promise<void> {
  await db.batch([
    db.prepare(`DELETE FROM sign_in_throttle WHERE kind = 'account' AND key_hash = ?1`).bind(attempt.accountKey),
    db
      .prepare(
        `UPDATE sign_in_throttle
         SET failures = failures - 1, locked_until = CASE WHEN failures - 1 < ?3 THEN NULL ELSE locked_until END
         WHERE kind = 'source' AND key_hash = ?1 AND first_failure_at = ?2 AND failures > 0`,
      )
      .bind(attempt.sourceKey, attempt.sourceFirstFailureAt, attempt.sourceLimit),
    db
      .prepare(`DELETE FROM sign_in_throttle WHERE kind = 'source' AND key_hash = ?1 AND failures = 0`)
      .bind(attempt.sourceKey),
  ])
}
