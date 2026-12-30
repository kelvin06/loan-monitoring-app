// All SQL lives in this module (docs/data-model.md, "Isolation").
// Functions that read or write a lender's data take the session context first
// and scope by ctx.lenderId / ctx.borrowerId, never by an id from the request.
// The only functions without a context are the ones that run before there is one (sign-in, lockout,
// session lookup, sign-out).
// The admin functions are the one place that takes a lender id; each checks ctx.role first.
import type { Borrower, LenderSettings, LenderStatus, LenderSummary, Role } from '../shared/api'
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

interface LoanBookRows {
  loans: D1Result
  instalments: D1Result
  events: D1Result
}

/** The three reads as the engine takes them, by loan id, each with its row of `loans`. */
function assembleLoans<Row extends LoanRow>({ loans, instalments, events }: LoanBookRows) {
  const byId = new Map<number, { row: Row; state: LoanState }>()
  for (const row of loans.results as Row[]) {
    const state: LoanState = {
      principal: row.principal_centavos,
      instalmentCount: row.instalment_count,
      releaseDate: row.release_date,
      penaltyBp: row.penalty_bp,
      graceDays: row.grace_days,
      instalments: [],
      entries: [],
    }
    byId.set(row.id, { row, state })
  }
  for (const row of instalments.results as InstalmentRow[]) {
    byId.get(row.loan_id)?.state.instalments.push({
      number: row.number,
      dueDate: row.due_date,
      principal: row.principal_centavos,
      interest: row.interest_centavos,
    })
  }
  for (const row of events.results as EventRow[]) {
    byId.get(row.loan_id)?.state.entries.push({
      id: row.id,
      seq: row.seq,
      type: row.type,
      date: row.event_date,
      cash: row.cash_centavos,
      discount: row.discount_centavos,
      targetId: row.target_event_id,
    })
  }
  return byId
}

const LOAN_COLUMNS = 'id, principal_centavos, instalment_count, release_date, penalty_bp, grace_days'
const INSTALMENT_COLUMNS = 'loan_id, number, due_date, principal_centavos, interest_centavos'
const EVENT_COLUMNS = 'loan_id, id, seq, type, event_date, cash_centavos, discount_centavos, target_event_id'

/**
 * Every lender's loans as the engine takes them, for the admin's totals: amounts and dates only, no
 * borrower, name or reason. The three reads are one batch, so they show the same moment.
 */
export async function readLoanBooks(db: D1Database, ctx: Ctx): Promise<Map<number, LoanState[]>> {
  adminOnly(ctx)
  const [loans, instalments, events] = await db.batch([
    db.prepare(`SELECT lender_id, ${LOAN_COLUMNS} FROM loans`),
    db.prepare(`SELECT ${INSTALMENT_COLUMNS} FROM instalments`),
    db.prepare(`SELECT ${EVENT_COLUMNS} FROM loan_events`),
  ])

  const books = new Map<number, LoanState[]>()
  const loaded = assembleLoans<LoanRow & { lender_id: number }>({
    loans: loans!,
    instalments: instalments!,
    events: events!,
  })
  for (const { row, state } of loaded.values()) {
    const book = books.get(row.lender_id)
    if (book) book.push(state)
    else books.set(row.lender_id, [state])
  }
  return books
}

// Borrowers, as their lender manages them. Every statement is scoped by ctx.lenderId.

function lenderOnly(ctx: Ctx): number {
  if (ctx.role !== 'lender' || ctx.lenderId === null) throw new Error('lender only')
  return ctx.lenderId
}

/** A borrower with its login, driven from the accounts so that the lender's index is used. */
const BORROWER_FROM = `FROM accounts a JOIN borrowers b ON b.id = a.borrower_id AND b.lender_id = a.lender_id
  WHERE a.lender_id = ?1 AND a.role = 'borrower'`
const BORROWER = `SELECT b.id, b.name, a.email, b.mobile, b.address ${BORROWER_FROM}`

/** `?2 = ''` is everyone. instr takes the text literally; lower() changes ASCII letters only. */
const MATCHES = `(?2 = '' OR instr(lower(b.name), lower(?2)) > 0 OR instr(lower(a.email), lower(?2)) > 0)`

/** One page of the lender's borrowers and the number of matches, read at the same moment. */
export async function searchBorrowers(
  db: D1Database,
  ctx: Ctx,
  query: { search: string; limit: number; offset: number },
): Promise<{ borrowers: Borrower[]; total: number }> {
  const lenderId = lenderOnly(ctx)
  const [count, page] = await db.batch([
    db.prepare(`SELECT count(*) AS total ${BORROWER_FROM} AND ${MATCHES}`).bind(lenderId, query.search),
    db
      .prepare(`${BORROWER} AND ${MATCHES} ORDER BY b.name COLLATE NOCASE, b.id LIMIT ?3 OFFSET ?4`)
      .bind(lenderId, query.search, query.limit, query.offset),
  ])
  return { borrowers: page!.results as Borrower[], total: (count!.results[0] as { total: number }).total }
}

export function getBorrower(db: D1Database, ctx: Ctx, borrowerId: number): Promise<Borrower | null> {
  return db.prepare(`${BORROWER} AND a.borrower_id = ?2`).bind(lenderOnly(ctx), borrowerId).first<Borrower>()
}

export function findBorrowerByRequestKey(db: D1Database, ctx: Ctx, requestKey: string): Promise<Borrower | null> {
  return db.prepare(`${BORROWER} AND b.request_key = ?2`).bind(lenderOnly(ctx), requestKey).first<Borrower>()
}

/** Whether another of this lender's borrowers signs in with this email. */
export async function borrowerEmailTaken(
  db: D1Database,
  ctx: Ctx,
  email: string,
  exceptBorrowerId: number | null = null,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 FROM accounts WHERE lender_id = ?1 AND role = 'borrower' AND email = ?2
         AND (?3 IS NULL OR borrower_id <> ?3)`,
    )
    .bind(lenderOnly(ctx), email, exceptBorrowerId)
    .first()
  return row !== null
}

export async function ownLenderSuspended(db: D1Database, ctx: Ctx): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 FROM lenders WHERE id = ?1 AND status = 'suspended'`)
    .bind(lenderOnly(ctx))
    .first()
  return row !== null
}

export interface BorrowerLoanState {
  id: number
  borrowerId: number
  state: LoanState
}

/**
 * The loans of these borrowers of this lender, as the engine takes them: amounts and dates only, no
 * reason, request key or author. Three reads in one batch, however many borrowers and loans.
 */
export async function readBorrowerLoans(
  db: D1Database,
  ctx: Ctx,
  borrowerIds: number[],
): Promise<BorrowerLoanState[]> {
  const lenderId = lenderOnly(ctx)
  if (borrowerIds.length === 0) return []
  const theirs = `lender_id = ?1 AND borrower_id IN (SELECT value FROM json_each(?2))`
  const theirLoans = `lender_id = ?1 AND loan_id IN (SELECT id FROM loans WHERE ${theirs})`
  const ids = JSON.stringify(borrowerIds)
  const [loans, instalments, events] = await db.batch(
    [
      `SELECT borrower_id, ${LOAN_COLUMNS} FROM loans WHERE ${theirs}`,
      `SELECT ${INSTALMENT_COLUMNS} FROM instalments WHERE ${theirLoans}`,
      `SELECT ${EVENT_COLUMNS} FROM loan_events WHERE ${theirLoans}`,
    ].map((sql) => db.prepare(sql).bind(lenderId, ids)),
  )
  const loaded = assembleLoans<LoanRow & { borrower_id: number }>({
    loans: loans!,
    instalments: instalments!,
    events: events!,
  })
  return [...loaded.values()].map(({ row, state }) => ({ id: row.id, borrowerId: row.borrower_id, state }))
}

/**
 * The borrower, its login with a temporary password and the audit row, all or nothing. Throws when the
 * database refuses: request key or email already used, or the lender suspended.
 */
export async function insertBorrower(
  db: D1Database,
  ctx: Ctx,
  borrower: {
    name: string
    mobile: string
    address: string | null
    email: string
    requestKey: string
    password: PasswordHash
    now: number
    expiresAt: number
  },
): Promise<void> {
  const lenderId = lenderOnly(ctx)
  const { password, requestKey, now } = borrower
  await db.batch([
    db
      .prepare(
        `INSERT INTO borrowers (lender_id, name, mobile, address, request_key, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
      )
      .bind(lenderId, borrower.name, borrower.mobile, borrower.address, requestKey, now),
    db
      .prepare(
        `INSERT INTO accounts (role, lender_id, borrower_id, email, password_hash, password_salt, hash_algorithm,
           hash_cost, must_change_password, temp_expires_at, password_set_at, created_at)
         SELECT 'borrower', lender_id, id, ?3, ?4, ?5, ?6, ?7, 1, ?8, ?9, ?9
         FROM borrowers WHERE lender_id = ?1 AND request_key = ?2`,
      )
      .bind(
        lenderId,
        requestKey,
        borrower.email,
        password.hash,
        password.salt,
        password.algorithm,
        password.cost,
        borrower.expiresAt,
        now,
      ),
    db
      .prepare(
        `INSERT INTO audit_log (at, actor_account_id, action, lender_id, record_type, record_id)
         SELECT ?3, ?4, 'borrower.create', lender_id, 'borrower', id
         FROM borrowers WHERE lender_id = ?1 AND request_key = ?2`,
      )
      .bind(lenderId, requestKey, now, ctx.accountId),
  ])
}

/**
 * Saves a borrower's details and login email with the audit row, which is written first, from the
 * stored values: the names of the changed fields, and the old and new email if that changed. Nothing is
 * written if nothing differs or the lender is suspended (a change of email case alone would otherwise
 * get past the triggers); the answer is false for the latter. A trigger ends the borrower's sessions
 * when the email changes by more than case. Throws when the database refuses the change.
 */
export async function updateBorrower(
  db: D1Database,
  ctx: Ctx,
  borrowerId: number,
  change: { name: string; mobile: string; address: string | null; email: string; now: number },
): Promise<boolean> {
  const lenderId = lenderOnly(ctx)
  const { name, mobile, address, email, now } = change
  const active = `EXISTS (SELECT 1 FROM lenders WHERE id = ?2 AND status = 'active')`
  const results = await db.batch([
    db
      .prepare(
        `INSERT INTO audit_log (at, actor_account_id, action, lender_id, record_type, record_id,
           old_values, new_values)
         SELECT ?7, ?8, 'borrower.update', b.lender_id, 'borrower', b.id,
           CASE WHEN a.email <> ?6 COLLATE BINARY THEN json_object('email', a.email) END,
           json_patch(
             json_object('fields', json((SELECT json_group_array(value) FROM json_each(json_array(
               CASE WHEN b.name <> ?3 THEN 'name' END,
               CASE WHEN a.email <> ?6 COLLATE BINARY THEN 'email' END,
               CASE WHEN b.mobile <> ?4 THEN 'mobile' END,
               CASE WHEN b.address IS NOT ?5 THEN 'address' END)) WHERE value IS NOT NULL))),
             json_object('email', CASE WHEN a.email <> ?6 COLLATE BINARY THEN ?6 END))
         FROM accounts a JOIN borrowers b ON b.id = a.borrower_id AND b.lender_id = a.lender_id
         WHERE a.lender_id = ?2 AND a.role = 'borrower' AND a.borrower_id = ?1 AND ${active}
           AND (b.name <> ?3 OR b.mobile <> ?4 OR b.address IS NOT ?5 OR a.email <> ?6 COLLATE BINARY)`,
      )
      .bind(borrowerId, lenderId, name, mobile, address, email, now, ctx.accountId),
    db
      .prepare(
        `UPDATE borrowers SET name = ?3, mobile = ?4, address = ?5
         WHERE id = ?1 AND lender_id = ?2 AND ${active} AND (name <> ?3 OR mobile <> ?4 OR address IS NOT ?5)`,
      )
      .bind(borrowerId, lenderId, name, mobile, address),
    db
      .prepare(
        `UPDATE accounts SET email = ?3
         WHERE borrower_id = ?1 AND lender_id = ?2 AND role = 'borrower' AND ${active} AND email <> ?3 COLLATE BINARY`,
      )
      .bind(borrowerId, lenderId, email),
    db.prepare(`SELECT 1 FROM lenders WHERE id = ?1 AND status = 'active'`).bind(lenderId),
  ])
  return results[3]!.results.length > 0
}

/**
 * Gives the borrower's login a new temporary password: a trigger ends its sessions. In the same batch
 * the audit row is written and the login's lockout counter (not the source counter) is cleared. Throws
 * when the database refuses it because the lender is suspended.
 */
export async function resetBorrowerPassword(
  db: D1Database,
  ctx: Ctx,
  borrowerId: number,
  reset: { password: PasswordHash; lockoutKey: string; now: number; expiresAt: number },
): Promise<void> {
  const lenderId = lenderOnly(ctx)
  const { password, now } = reset
  await db.batch([
    db
      .prepare(
        `UPDATE accounts SET password_hash = ?3, password_salt = ?4, hash_algorithm = ?5, hash_cost = ?6,
           must_change_password = 1, temp_expires_at = ?7, password_set_at = ?8, password_reset_at = ?8
         WHERE borrower_id = ?1 AND lender_id = ?2 AND role = 'borrower'`,
      )
      .bind(borrowerId, lenderId, password.hash, password.salt, password.algorithm, password.cost, reset.expiresAt, now),
    db
      .prepare(
        `INSERT INTO audit_log (at, actor_account_id, action, lender_id, record_type, record_id)
         SELECT ?4, ?5, 'password.reset', lender_id, 'account', id
         FROM accounts WHERE borrower_id = ?1 AND lender_id = ?2 AND role = 'borrower' AND password_hash = ?3`,
      )
      .bind(borrowerId, lenderId, password.hash, now, ctx.accountId),
    db.prepare(`DELETE FROM sign_in_throttle WHERE kind = 'account' AND key_hash = ?1`).bind(reset.lockoutKey),
  ])
}

// A lender's loan defaults. Every statement is scoped by ctx.lenderId.

/**
 * The stored settings of lender ?1 as one JSON text, or NULL if never saved. Its keys and their order
 * are those of LenderSettings as JSON.stringify writes it, so equal settings are equal texts.
 */
const STORED_SETTINGS = `(SELECT json_object('method', s.method, 'rateBp', s.rate_bp, 'penaltyBp', s.penalty_bp,
    'graceDays', s.grace_days, 'fees', json((
      SELECT json_group_array(json(CASE kind
          WHEN 'fixed' THEN json_object('name', name, 'kind', kind, 'amountCentavos', amount_centavos)
          ELSE json_object('name', name, 'kind', kind, 'percentBp', percent_bp) END))
      FROM (SELECT * FROM lender_setting_fees WHERE lender_id = ?1 ORDER BY position))))
  FROM lender_settings s WHERE s.lender_id = ?1)`

/** The lender's settings, or null if never saved. One statement, so head and fees are of one moment. */
export async function readSettings(db: D1Database, ctx: Ctx): Promise<LenderSettings | null> {
  const row = await db
    .prepare(`SELECT ${STORED_SETTINGS} AS settings`)
    .bind(lenderOnly(ctx))
    .first<{ settings: string | null }>()
  return row?.settings ? (JSON.parse(row.settings) as LenderSettings) : null
}

/**
 * Replaces the lender's settings in one batch. The audit row (full old and new values) and the change of
 * `updated_at` happen only if something differs from what is stored, compared inside the batch, so the
 * same form sent twice is recorded once. Writes nothing and answers false if the lender is suspended.
 * `settings` must be cleaned, with the keys in the order of STORED_SETTINGS.
 */
export async function writeSettings(
  db: D1Database,
  ctx: Ctx,
  settings: LenderSettings,
  now: number,
): Promise<boolean> {
  const lenderId = lenderOnly(ctx)
  const next = JSON.stringify(settings)
  const active = `EXISTS (SELECT 1 FROM lenders WHERE id = ?1 AND status = 'active')`
  const results = await db.batch([
    db
      .prepare(
        `INSERT INTO audit_log (at, actor_account_id, action, lender_id, record_type, record_id,
           old_values, new_values)
         SELECT ?3, ?4, 'settings.save', ?1, 'settings', ?1, ${STORED_SETTINGS}, ?2
         WHERE ${active} AND ${STORED_SETTINGS} IS NOT ?2`,
      )
      .bind(lenderId, next, now, ctx.accountId),
    // Before the fees are replaced, so that the comparison still sees the old ones.
    db
      .prepare(
        `INSERT INTO lender_settings (lender_id, method, rate_bp, penalty_bp, grace_days, updated_at)
         SELECT ?1, ?2 ->> '$.method', ?2 ->> '$.rateBp', ?2 ->> '$.penaltyBp', ?2 ->> '$.graceDays', ?3
         WHERE ${active} AND ${STORED_SETTINGS} IS NOT ?2
         ON CONFLICT (lender_id) DO UPDATE SET method = excluded.method, rate_bp = excluded.rate_bp,
           penalty_bp = excluded.penalty_bp, grace_days = excluded.grace_days, updated_at = excluded.updated_at`,
      )
      .bind(lenderId, next, now),
    db.prepare(`DELETE FROM lender_setting_fees WHERE lender_id = ?1 AND ${active}`).bind(lenderId),
    db
      .prepare(
        `INSERT INTO lender_setting_fees (lender_id, position, name, kind, amount_centavos, percent_bp)
         SELECT ?1, key + 1, value ->> '$.name', value ->> '$.kind', value ->> '$.amountCentavos',
           value ->> '$.percentBp'
         FROM json_each(?2, '$.fees') WHERE ${active}`,
      )
      .bind(lenderId, next),
    db.prepare(`SELECT 1 WHERE ${active}`).bind(lenderId),
  ])
  return results[4]!.results.length > 0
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
