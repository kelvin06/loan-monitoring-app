// All SQL lives in this module (docs/data-model.md, "Isolation").
// Functions that read or write a lender's data take the session context first
// and scope by ctx.lenderId / ctx.borrowerId, never by an id from the request.
// The only functions without a context are the ones that run before there is one (sign-in, lockout,
// session lookup, sign-out).
// The admin functions are the one place that takes a lender id; each checks ctx.role first.
import type { LenderStatus, LenderSummary, Role } from '../shared/api'
import type { PasswordHash } from './credentials.mjs'
import type { EntryType, LoanState } from './engine/replay'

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

// Lenders, as the admin manages them. Borrowers are counted and never read; loans give only totals.

function adminOnly(ctx: Ctx): void {
  if (ctx.role !== 'admin') throw new Error('admin only')
}

const LENDER_SUMMARY = `SELECT l.id, l.code, l.name, a.email, l.status,
    (SELECT count(*) FROM borrowers b WHERE b.lender_id = l.id) AS borrowerCount
  FROM lenders l JOIN accounts a ON a.lender_id = l.id AND a.role = 'lender'`

export async function listLenders(db: D1Database, ctx: Ctx): Promise<LenderSummary[]> {
  adminOnly(ctx)
  const { results } = await db.prepare(`${LENDER_SUMMARY} ORDER BY l.name COLLATE NOCASE, l.id`).all<LenderSummary>()
  return results
}

export function getLender(db: D1Database, ctx: Ctx, lenderId: number): Promise<LenderSummary | null> {
  adminOnly(ctx)
  return db.prepare(`${LENDER_SUMMARY} WHERE l.id = ?1`).bind(lenderId).first<LenderSummary>()
}

export function findLenderByRequestKey(db: D1Database, ctx: Ctx, requestKey: string): Promise<LenderSummary | null> {
  adminOnly(ctx)
  return db.prepare(`${LENDER_SUMMARY} WHERE l.request_key = ?1`).bind(requestKey).first<LenderSummary>()
}

/** Whether the admin or a lender other than `exceptLenderId` signs in with this email. */
export async function staffEmailTaken(
  db: D1Database,
  ctx: Ctx,
  email: string,
  exceptLenderId: number | null = null,
): Promise<boolean> {
  adminOnly(ctx)
  const row = await db
    .prepare(
      `SELECT 1 FROM accounts WHERE email = ?1 AND role IN ('admin', 'lender')
         AND (?2 IS NULL OR lender_id IS NOT ?2)`,
    )
    .bind(email, exceptLenderId)
    .first()
  return row !== null
}

export async function lenderCodeTaken(db: D1Database, ctx: Ctx, code: string): Promise<boolean> {
  adminOnly(ctx)
  return (await db.prepare('SELECT 1 FROM lenders WHERE code = ?1').bind(code).first()) !== null
}

/**
 * The lender, its login with a temporary password and the audit row, all or nothing. Throws when the
 * database refuses: code, request key or email already used.
 */
export async function insertLender(
  db: D1Database,
  ctx: Ctx,
  lender: {
    code: string
    name: string
    email: string
    requestKey: string
    password: PasswordHash
    now: number
    expiresAt: number
  },
): Promise<void> {
  adminOnly(ctx)
  const { password, requestKey, now } = lender
  await db.batch([
    db
      .prepare('INSERT INTO lenders (code, name, request_key, created_at) VALUES (?1, ?2, ?3, ?4)')
      .bind(lender.code, lender.name, requestKey, now),
    db
      .prepare(
        `INSERT INTO accounts (role, lender_id, email, password_hash, password_salt, hash_algorithm, hash_cost,
           must_change_password, temp_expires_at, password_set_at, created_at)
         SELECT 'lender', id, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8, ?8 FROM lenders WHERE request_key = ?1`,
      )
      .bind(
        requestKey,
        lender.email,
        password.hash,
        password.salt,
        password.algorithm,
        password.cost,
        lender.expiresAt,
        now,
      ),
    db
      .prepare(
        `INSERT INTO audit_log (at, actor_account_id, action, lender_id, record_type, record_id)
         SELECT ?2, ?3, 'lender.create', id, 'lender', id FROM lenders WHERE request_key = ?1`,
      )
      .bind(requestKey, now, ctx.accountId),
  ])
}

/**
 * Saves name and login email with the audit row. The audit row is written first, from the stored
 * values, and only if one of them differs. A trigger ends the sessions when the email changes by more
 * than case. Throws when the database refuses the email.
 */
export async function updateLender(
  db: D1Database,
  ctx: Ctx,
  lenderId: number,
  change: { name: string; email: string; now: number },
): Promise<void> {
  adminOnly(ctx)
  const { name, email, now } = change
  await db.batch([
    db
      .prepare(
        `INSERT INTO audit_log (at, actor_account_id, action, lender_id, record_type, record_id,
           old_values, new_values)
         SELECT ?4, ?5, 'lender.update', l.id, 'lender', l.id,
           json_object('name', l.name, 'email', a.email), json_object('name', ?2, 'email', ?3)
         FROM lenders l JOIN accounts a ON a.lender_id = l.id AND a.role = 'lender'
         WHERE l.id = ?1 AND (l.name <> ?2 OR a.email <> ?3 COLLATE BINARY)`,
      )
      .bind(lenderId, name, email, now, ctx.accountId),
    db.prepare('UPDATE lenders SET name = ?2 WHERE id = ?1 AND name <> ?2').bind(lenderId, name),
    db
      .prepare(`UPDATE accounts SET email = ?2 WHERE lender_id = ?1 AND role = 'lender' AND email <> ?2 COLLATE BINARY`)
      .bind(lenderId, email),
  ])
}

/**
 * Suspends or reactivates, with the audit row; nothing happens if the lender is already there. A
 * trigger ends the lender's own sessions on suspension.
 */
export async function setLenderStatus(
  db: D1Database,
  ctx: Ctx,
  lenderId: number,
  status: LenderStatus,
  now: number,
): Promise<void> {
  adminOnly(ctx)
  const action = status === 'suspended' ? 'lender.suspend' : 'lender.reactivate'
  await db.batch([
    db
      .prepare(
        `INSERT INTO audit_log (at, actor_account_id, action, lender_id, record_type, record_id)
         SELECT ?3, ?4, ?5, id, 'lender', id FROM lenders WHERE id = ?1 AND status <> ?2`,
      )
      .bind(lenderId, status, now, ctx.accountId, action),
    db.prepare('UPDATE lenders SET status = ?2 WHERE id = ?1 AND status <> ?2').bind(lenderId, status),
  ])
}

/**
 * Gives the lender's account a new temporary password: a trigger ends its sessions. In the same batch
 * the audit row is written and the account's lockout counter (not the source counter) is cleared.
 */
export async function resetLenderPassword(
  db: D1Database,
  ctx: Ctx,
  lenderId: number,
  reset: { password: PasswordHash; lockoutKey: string; now: number; expiresAt: number },
): Promise<void> {
  adminOnly(ctx)
  const { password, now } = reset
  await db.batch([
    db
      .prepare(
        `UPDATE accounts SET password_hash = ?2, password_salt = ?3, hash_algorithm = ?4, hash_cost = ?5,
           must_change_password = 1, temp_expires_at = ?6, password_set_at = ?7, password_reset_at = ?7
         WHERE lender_id = ?1 AND role = 'lender'`,
      )
      .bind(lenderId, password.hash, password.salt, password.algorithm, password.cost, reset.expiresAt, now),
    db
      .prepare(
        `INSERT INTO audit_log (at, actor_account_id, action, lender_id, record_type, record_id)
         SELECT ?3, ?4, 'password.reset', lender_id, 'account', id
         FROM accounts WHERE lender_id = ?1 AND role = 'lender' AND password_hash = ?2`,
      )
      .bind(lenderId, password.hash, now, ctx.accountId),
    db.prepare(`DELETE FROM sign_in_throttle WHERE kind = 'account' AND key_hash = ?1`).bind(reset.lockoutKey),
  ])
}

interface LoanRow {
  lender_id: number
  id: number
  principal_centavos: number
  instalment_count: number
  release_date: string
  penalty_bp: number
  grace_days: number
}

interface InstalmentRow {
  loan_id: number
  number: number
  due_date: string
  principal_centavos: number
  interest_centavos: number
}

interface EventRow {
  loan_id: number
  id: number
  seq: number
  type: EntryType
  event_date: string
  cash_centavos: number
  discount_centavos: number
  target_event_id: number | null
}

/**
 * Every lender's loans as the engine takes them, for the admin's totals: amounts and dates only, no
 * borrower, name or reason. The three reads are one batch, so they show the same moment.
 */
export async function readLoanBooks(db: D1Database, ctx: Ctx): Promise<Map<number, LoanState[]>> {
  adminOnly(ctx)
  const [loans, instalments, events] = await db.batch([
    db.prepare(
      `SELECT lender_id, id, principal_centavos, instalment_count, release_date, penalty_bp, grace_days FROM loans`,
    ),
    db.prepare(`SELECT loan_id, number, due_date, principal_centavos, interest_centavos FROM instalments`),
    db.prepare(
      `SELECT loan_id, id, seq, type, event_date, cash_centavos, discount_centavos, target_event_id FROM loan_events`,
    ),
  ])

  const books = new Map<number, LoanState[]>()
  const byLoan = new Map<number, LoanState>()
  for (const row of loans!.results as LoanRow[]) {
    const loan: LoanState = {
      principal: row.principal_centavos,
      instalmentCount: row.instalment_count,
      releaseDate: row.release_date,
      penaltyBp: row.penalty_bp,
      graceDays: row.grace_days,
      instalments: [],
      entries: [],
    }
    byLoan.set(row.id, loan)
    const book = books.get(row.lender_id)
    if (book) book.push(loan)
    else books.set(row.lender_id, [loan])
  }
  for (const row of instalments!.results as InstalmentRow[]) {
    byLoan.get(row.loan_id)?.instalments.push({
      number: row.number,
      dueDate: row.due_date,
      principal: row.principal_centavos,
      interest: row.interest_centavos,
    })
  }
  for (const row of events!.results as EventRow[]) {
    byLoan.get(row.loan_id)?.entries.push({
      id: row.id,
      seq: row.seq,
      type: row.type,
      date: row.event_date,
      cash: row.cash_centavos,
      discount: row.discount_centavos,
      targetId: row.target_event_id,
    })
  }
  return books
}

/** The signed-in lender's own record. */
export function ownLender(db: D1Database, ctx: Ctx) {
  return db
    .prepare(
      `SELECT l.name, l.code, l.status, a.password_reset_at AS passwordResetAt
       FROM accounts a JOIN lenders l ON l.id = a.lender_id
       WHERE a.id = ?1 AND l.id = ?2`,
    )
    .bind(ctx.accountId, ctx.lenderId)
    .first<{ name: string; code: string; status: LenderStatus; passwordResetAt: number | null }>()
}
