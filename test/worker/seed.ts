// Invented test data, written through the D1 binding the way the app will write it.
import { env } from 'cloudflare:test'

let n = 0
export const key = () => `req-${String(++n).padStart(8, '0')}`
export const now = () => Math.floor(Date.now() / 1000)

export function sql(query: string, ...values: unknown[]) {
  return env.DB.prepare(query).bind(...values)
}

export async function scalar<T = number>(query: string, ...values: unknown[]): Promise<T> {
  const row = await sql(query, ...values).first<Record<string, T>>()
  return Object.values(row!)[0]!
}

export function insert(table: string, row: Record<string, unknown>, verb = 'INSERT') {
  const columns = Object.keys(row)
  return sql(
    `${verb} INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`,
    ...Object.values(row),
  )
}

export function accountRow(role: string, email: string, lenderId: number | null, borrowerId: number | null = null) {
  const at = now()
  const temporary = role !== 'admin'
  return {
    role,
    lender_id: lenderId,
    borrower_id: borrowerId,
    email,
    password_hash: 'a'.repeat(64),
    password_salt: 'b'.repeat(32),
    hash_algorithm: 'pbkdf2-sha256',
    hash_cost: 100000,
    must_change_password: temporary ? 1 : 0,
    temp_expires_at: temporary ? at + 604800 : null,
    password_set_at: at,
  }
}

export interface Lender {
  id: number
  accountId: number
  borrowerId: number
  borrowerAccountId: number
}

/** A lender with its login and one borrower with a login. */
export async function makeLender(code: string): Promise<Lender> {
  const email = `${code.toLowerCase()}@example.com`
  await insert('lenders', { code, name: `Lender ${code}`, request_key: key() }).run()
  const id = await scalar('SELECT id FROM lenders WHERE code = ?', code)
  await insert('accounts', accountRow('lender', email, id)).run()
  const accountId = await scalar("SELECT id FROM accounts WHERE lender_id = ? AND role = 'lender'", id)
  await insert('borrowers', { lender_id: id, name: 'Borrower', mobile: '0900', request_key: key() }).run()
  const borrowerId = await scalar('SELECT max(id) FROM borrowers WHERE lender_id = ?', id)
  await insert('accounts', accountRow('borrower', `b.${email}`, id, borrowerId)).run()
  const borrowerAccountId = await scalar('SELECT id FROM accounts WHERE borrower_id = ?', borrowerId)
  return { id, accountId, borrowerId, borrowerAccountId }
}

export interface LoanOptions {
  borrowerId?: number
  createdBy?: number
  requestKey?: string
  seal?: boolean
  release?: string
  firstDue?: string
  /** Overrides loan columns after the normal values are filled in. */
  columns?: Record<string, unknown>
  /** Principal part of the last instalment. */
  lastPrincipal?: number
}

/** The statements of the "create loan" batch: 10,000.00, flat 5%, 6 months, one fixed fee. */
export function loanStatements(lender: Lender, options: LoanOptions = {}) {
  const requestKey = options.requestKey ?? key()
  const loanId = '(SELECT id FROM loans WHERE lender_id = ?1 AND request_key = ?2)'
  const child = (query: string, ...values: unknown[]) => sql(query, lender.id, requestKey, ...values)
  const statements = [
    insert('loans', {
      lender_id: lender.id,
      borrower_id: options.borrowerId ?? lender.borrowerId,
      request_key: requestKey,
      loan_amount_centavos: 1000000,
      down_payment_centavos: 0,
      principal_centavos: 1000000,
      fee_count: 1,
      fee_total_centavos: 15000,
      money_released_centavos: 985000,
      rate_bp: 500,
      term_months: 6,
      method: 'flat',
      schedule_type: 'monthly',
      instalment_count: 6,
      release_date: options.release ?? '2026-01-15',
      first_due_date: options.firstDue ?? '2026-02-15',
      penalty_bp: 500,
      grace_days: 3,
      created_by: options.createdBy ?? lender.accountId,
      ...options.columns,
    }),
    child(
      `INSERT INTO loan_fees (lender_id, loan_id, position, name, kind, amount_centavos)
       VALUES (?1, ${loanId}, 1, 'Document fee', 'fixed', 15000)`,
    ),
    ...[1, 2, 3, 4, 5, 6].map((number) =>
      child(
        `INSERT INTO instalments (lender_id, loan_id, number, due_date, principal_centavos, interest_centavos)
         VALUES (?1, ${loanId}, ?3, ?4, ?5, 50000)`,
        number,
        `2026-0${number + 1}-15`,
        number < 6 ? 166667 : (options.lastPrincipal ?? 166665),
      ),
    ),
  ]
  if (options.seal ?? true) {
    statements.push(child(`INSERT INTO loan_seals (loan_id, lender_id) VALUES (${loanId}, ?1)`))
  }
  return { requestKey, statements }
}

export async function makeLoan(lender: Lender, options: LoanOptions = {}): Promise<number> {
  const { requestKey, statements } = loanStatements(lender, options)
  await env.DB.batch(statements)
  return scalar('SELECT id FROM loans WHERE lender_id = ? AND request_key = ?', lender.id, requestKey)
}

export interface EventOptions {
  type?: 'payment' | 'payoff' | 'reversal' | 'cancel'
  date?: string
  cash?: unknown
  discount?: unknown
  reason?: string | null
  target?: number | null
  seq?: number
  requestKey?: string
  createdBy?: number
}

export async function eventStatement(lender: Lender, loanId: number, options: EventOptions = {}) {
  const type = options.type ?? 'payment'
  const seq =
    options.seq ?? (await scalar('SELECT coalesce(max(seq), 0) + 1 FROM loan_events WHERE loan_id = ?', loanId))
  return insert('loan_events', {
    lender_id: lender.id,
    loan_id: loanId,
    seq,
    type,
    event_date: options.date ?? '2026-02-10',
    cash_centavos: options.cash ?? (type === 'payment' || type === 'payoff' ? 100 : 0),
    discount_centavos: options.discount ?? 0,
    reason: options.reason ?? null,
    target_event_id: options.target ?? null,
    request_key: options.requestKey ?? key(),
    created_by: options.createdBy ?? lender.accountId,
  })
}

export async function makeEvent(lender: Lender, loanId: number, options: EventOptions = {}): Promise<number> {
  const requestKey = options.requestKey ?? key()
  await (await eventStatement(lender, loanId, { ...options, requestKey })).run()
  return scalar('SELECT id FROM loan_events WHERE lender_id = ? AND request_key = ?', lender.id, requestKey)
}
