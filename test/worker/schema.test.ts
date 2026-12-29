// The guards of migrations/0001_init.sql, exercised through the Worker's D1 binding.
import { applyD1Migrations, env, reset } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  accountRow,
  eventStatement,
  insert,
  key,
  loanStatements,
  makeEvent,
  makeLender,
  makeLoan,
  now,
  scalar,
  sql,
  type Lender,
} from './seed'

let l1: Lender
let l2: Lender
let loan1: number
let loan2: number
let pay1: number
let pay2: number

beforeEach(async () => {
  await reset()
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
  l1 = await makeLender('TAMA23')
  l2 = await makeLender('BUKAS4')
  loan1 = await makeLoan(l1)
  loan2 = await makeLoan(l2)
  pay1 = await makeEvent(l1, loan1)
  pay2 = await makeEvent(l2, loan2)
  await insert('audit_log', {
    actor_account_id: l1.accountId,
    action: 'loan.create',
    lender_id: l1.id,
    record_type: 'loan',
    record_id: loan1,
  }).run()
})

const tables = [
  'lenders',
  'borrowers',
  'accounts',
  'loans',
  'loan_fees',
  'instalments',
  'loan_seals',
  'loan_events',
  'audit_log',
]

/** Every row of every protected table, to show a refused statement changed nothing. */
async function snapshot() {
  const results = await env.DB.batch(tables.map((table) => sql(`SELECT * FROM ${table}`)))
  return JSON.stringify(results.map((r) => r.results))
}

async function refused(statement: D1PreparedStatement, message: string | RegExp) {
  const before = await snapshot()
  await expect(statement.run()).rejects.toThrow(message)
  expect(await snapshot()).toBe(before)
}

async function refusedBatch(statements: D1PreparedStatement[], message: string | RegExp) {
  const before = await snapshot()
  await expect(env.DB.batch(statements)).rejects.toThrow(message)
  expect(await snapshot()).toBe(before)
}

const columnsOf = async (table: string) =>
  (await sql(`PRAGMA table_info(${table})`).all<{ name: string }>()).results.map((c) => c.name)

describe('schema on D1', () => {
  it('has foreign keys on and no violations', async () => {
    expect(await scalar('PRAGMA foreign_keys')).toBe(1)
    expect((await sql('PRAGMA foreign_key_check').all()).results).toEqual([])
  })

  it('makes every table STRICT', async () => {
    const { results } = await sql(
      `SELECT name, sql FROM sqlite_master WHERE type = 'table'
       AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'`,
    ).all<{ name: string; sql: string }>()
    expect(results).toHaveLength(13)
    expect(results.filter((t) => !/\)\s*STRICT\b/.test(t.sql)).map((t) => t.name)).toEqual([])
  })
})

describe('cross-lender references', () => {
  it('refuses a loan for the other lender borrower', async () => {
    await refusedBatch(loanStatements(l1, { borrowerId: l2.borrowerId }).statements, 'FOREIGN KEY')
  })

  it('refuses a loan or entry made by the other lender account', async () => {
    await refusedBatch(loanStatements(l1, { createdBy: l2.accountId }).statements, 'not entered by this lender')
    await refused(await eventStatement(l1, loan1, { createdBy: l2.accountId }), 'not entered by this lender')
  })

  it('refuses a payment of lender 2 on a lender 1 loan', async () => {
    await refused(await eventStatement(l2, loan1), 'FOREIGN KEY')
  })

  it('refuses a fee or instalment of lender 2 on an open lender 1 loan', async () => {
    for (const child of ['loan_fees', 'instalments']) {
      const open = loanStatements(l1, { seal: false })
      const id = `(SELECT id FROM loans WHERE lender_id = ${l1.id} AND request_key = '${open.requestKey}')`
      const bad =
        child === 'loan_fees'
          ? `INSERT INTO loan_fees (lender_id,loan_id,position,name,kind,amount_centavos) VALUES (?,${id},2,'x','fixed',1)`
          : `INSERT INTO instalments (lender_id,loan_id,number,due_date,principal_centavos,interest_centavos) VALUES (?,${id},7,'2026-08-15',1,0)`
      await refusedBatch([open.statements[0]!, sql(bad, l2.id)], 'FOREIGN KEY')
    }
  })

  it('refuses a reversal of another loan payment and another lender borrower login', async () => {
    await refused(await eventStatement(l1, loan1, { type: 'reversal', reason: 'x', target: pay2 }), 'on this loan')
    await refused(
      insert('accounts', accountRow('borrower', 'z@example.com', l2.id, l1.borrowerId)),
      /FOREIGN KEY|already exists/,
    )
  })

  it('refuses moving rows between lenders, and an audit entry naming another lender', async () => {
    await refused(sql('UPDATE borrowers SET lender_id = ? WHERE id = ?', l2.id, l1.borrowerId), 'cannot be moved')
    await refused(sql('UPDATE accounts SET lender_id = ? WHERE id = ?', l2.id, l1.accountId), 'cannot change')
    await refused(
      insert('audit_log', { actor_account_id: l1.accountId, action: 'x', lender_id: l2.id, record_type: 'loan', record_id: 1 }),
      'another lender',
    )
  })
})

describe('history cannot be deleted, edited or replaced', () => {
  it.each(tables)('refuses DELETE and INSERT OR REPLACE on %s', async (table) => {
    await refused(sql(`DELETE FROM ${table}`), table === 'audit_log' ? 'append-only' : 'never deleted')
    await refused(sql(`INSERT OR REPLACE INTO ${table} SELECT * FROM ${table} LIMIT 1`), /already|temporary|read it again/)
  })

  it.each(['loans', 'loan_fees', 'instalments', 'loan_seals', 'loan_events', 'audit_log'])(
    'refuses an UPDATE of any column of %s',
    async (table) => {
      for (const column of await columnsOf(table)) {
        await refused(sql(`UPDATE ${table} SET ${column} = ${column}`), /locked|never|append-only/)
      }
    },
  )

  // Several triggers can apply to one row; which message wins is not part of the guarantee.
  it('refuses a replace of a payment by request key or by sequence', async () => {
    const row = (await sql('SELECT * FROM loan_events WHERE id = ?', pay1).first<Record<string, unknown>>())!
    await refused(insert('loan_events', { ...row, id: 500, seq: 99, cash_centavos: 1 }, 'INSERT OR REPLACE'), /already recorded|read it again/)
    await refused(
      insert('loan_events', { ...row, id: 501, request_key: 'other-0001', cash_centavos: 1 }, 'INSERT OR REPLACE'),
      'read it again',
    )
  })

  it('refuses an upsert over a payment, a loan or a borrower login', async () => {
    await refused(
      sql(
        `INSERT INTO loan_events (lender_id,loan_id,seq,type,event_date,cash_centavos,request_key,created_by)
         SELECT lender_id,loan_id,seq,type,event_date,1,request_key,created_by FROM loan_events WHERE id = ?
         ON CONFLICT (lender_id,request_key) DO UPDATE SET cash_centavos = 1`,
        pay1,
      ),
      'read it again',
    )
    await refused(
      sql(
        `INSERT INTO loans SELECT * FROM loans WHERE id = ?
         ON CONFLICT (id) DO UPDATE SET rate_bp = 1`,
        loan1,
      ),
      'already exists',
    )
    await refused(
      sql(
        `INSERT INTO accounts SELECT * FROM accounts WHERE id = ?
         ON CONFLICT (id) DO UPDATE SET email = 'q@example.com'`,
        l1.borrowerAccountId,
      ),
      'already exists',
    )
  })

  it('refuses UPDATE OR REPLACE that would remove another row', async () => {
    await refused(sql("UPDATE OR REPLACE accounts SET email = 'bukas4@example.com' WHERE id = ?", l1.accountId), 'already used')
    await refused(sql("UPDATE OR REPLACE lenders SET code = 'BUKAS4' WHERE id = ?", l1.id), 'cannot change')
    await refused(sql('UPDATE OR REPLACE loans SET request_key = request_key WHERE id = ?', loan1), 'locked')
    await refused(sql('UPDATE loans SET rowid = 900 WHERE id = ?', loan1), 'locked')
  })

  it('refuses adding a fee or instalment to a saved loan', async () => {
    await refused(
      insert('loan_fees', { lender_id: l1.id, loan_id: loan1, position: 2, name: 'late', kind: 'fixed', amount_centavos: 1 }),
      'already saved',
    )
    await refused(
      insert('instalments', {
        lender_id: l1.id, loan_id: loan1, number: 7, due_date: '2026-08-15', principal_centavos: 1, interest_centavos: 0,
      }),
      'already saved',
    )
  })
})

describe('batch(), seal and deferred foreign key', () => {
  it('commits a full valid loan', async () => {
    const id = await makeLoan(l1)
    expect(await scalar('SELECT count(*) FROM instalments WHERE loan_id = ?', id)).toBe(6)
    expect(await scalar('SELECT count(*) FROM loan_seals WHERE loan_id = ?', id)).toBe(1)
  })

  it('leaves nothing of a loan without a seal', async () => {
    await refusedBatch(loanStatements(l1, { seal: false }).statements, 'FOREIGN KEY')
  })

  it('leaves nothing of a loan with a wrong principal sum', async () => {
    await refusedBatch(loanStatements(l1, { lastPrincipal: 1 }).statements, 'do not match')
  })

  it('rolls back earlier statements when the last one fails', async () => {
    await refusedBatch(
      [
        insert('borrowers', { lender_id: l1.id, name: 'n', mobile: '1', request_key: key() }),
        sql('DELETE FROM loans'),
      ],
      'never deleted',
    )
  })

  it('takes a 120 row schedule from one json_each statement', async () => {
    const open = loanStatements(l1, {
      seal: false,
      columns: {
        schedule_type: 'semi_monthly', due_day_1: 1, due_day_2: 16, term_months: 60, instalment_count: 120,
        fee_count: 0, fee_total_centavos: 0, money_released_centavos: 1000000,
      },
      firstDue: '2026-02-01',
    })
    const rows = Array.from({ length: 120 }, (_, i) => ({
      d: new Date(Date.UTC(2026, 1, 1 + i * 15)).toISOString().slice(0, 10),
      p: i < 119 ? 8333 : 1000000 - 8333 * 119,
    }))
    const id = `(SELECT id FROM loans WHERE lender_id = ?1 AND request_key = ?2)`
    await env.DB.batch([
      open.statements[0]!,
      sql(
        `INSERT INTO instalments (lender_id,loan_id,number,due_date,principal_centavos,interest_centavos)
         SELECT ?1, ${id}, key + 1, value ->> 'd', value ->> 'p', 1 FROM json_each(?3)`,
        l1.id, open.requestKey, JSON.stringify(rows),
      ),
      sql(`INSERT INTO loan_seals (loan_id, lender_id) VALUES (${id}, ?1)`, l1.id, open.requestKey),
    ])
    expect(await scalar('SELECT count(*) FROM instalments WHERE lender_id = ? AND number > 6', l1.id)).toBe(114)
  })
})

describe('types, dates and order', () => {
  it.each([1.5, 'abc', '1.5'])('STRICT refuses %j as money', async (bad) => {
    await refused(await eventStatement(l1, loan1, { cash: bad }), /cannot store/)
    await refusedBatch(loanStatements(l1, { columns: { rate_bp: bad } }).statements, /cannot store/)
  })

  it('refuses dates in the future, using date(now) inside triggers', async () => {
    const day = (offset: number) => new Date(Date.now() + 8 * 3600_000 + offset * 86400_000).toISOString().slice(0, 10)
    await refusedBatch(
      loanStatements(l1, { release: day(1), firstDue: day(10) }).statements,
      'release date in the future',
    )
    await refused(await eventStatement(l1, loan1, { date: day(1) }), 'future')
    await refused(await eventStatement(l1, loan1, { date: '2026-01-14' }), 'release')
    await (await eventStatement(l1, loan1, { date: day(0) })).run()
  })

  it('refuses a stale or skipped seq, and rolls its audit row back with it', async () => {
    const stale = await scalar('SELECT max(seq) FROM loan_events WHERE loan_id = ?', loan1)
    await (await eventStatement(l1, loan1, { seq: stale + 1 })).run()
    await refusedBatch(
      [
        insert('audit_log', {
          actor_account_id: l1.accountId, action: 'payment.record', lender_id: l1.id, record_type: 'loan_event', record_id: 1,
        }),
        await eventStatement(l1, loan1, { seq: stale + 1 }),
      ],
      'read it again',
    )
    await refused(await eventStatement(l1, loan1, { seq: stale + 3 }), 'read it again')
  })

  it('refuses repeated request keys', async () => {
    const requestKey = key()
    await makeLoan(l1, { requestKey })
    await refusedBatch(loanStatements(l1, { requestKey }).statements, 'already exists')
    await makeLoan(l2, { requestKey })
  })

  it('follows the payoff, reversal and cancel rules', async () => {
    const loan = await makeLoan(l1)
    const paid = await makeEvent(l1, loan, { cash: 100 })
    await refused(await eventStatement(l1, loan, { type: 'payoff', date: '2026-02-09' }), 'before a payment')
    await refused(await eventStatement(l1, loan, { type: 'cancel', reason: 'r' }), 'active payments')
    const payoff = await makeEvent(l1, loan, { type: 'payoff', cash: 500 })
    await refused(await eventStatement(l1, loan, {}), 'paid off')
    const undone = await makeEvent(l1, loan, { type: 'reversal', reason: 'r', target: payoff })
    await refused(await eventStatement(l1, loan, { type: 'reversal', reason: 'r', target: payoff }), 'already recorded')
    await refused(await eventStatement(l1, loan, { type: 'reversal', reason: 'r', target: undone }), 'can be reversed')
    await makeEvent(l1, loan, { type: 'reversal', reason: 'r', target: paid })
    await makeEvent(l1, loan, { type: 'cancel', reason: 'wrong loan' })
    await refused(await eventStatement(l1, loan, {}), 'cancelled')
  })
})

describe('audit key filter (json_tree)', () => {
  const audit = (newValues: string) =>
    insert('audit_log', {
      actor_account_id: l1.accountId, action: 'x', lender_id: l1.id, record_type: 'account', record_id: 1,
      new_values: newValues,
    })

  it.each(['{"password":"x"}', '{"a":{"token_hash":"x"}}', '{"a":[{"Salt":1}]}', '{"must_change_password":1}'])(
    'refuses %s',
    async (values) => {
      await refused(audit(values), 'secrets')
    },
  )

  it('accepts ordinary values and refuses invalid JSON', async () => {
    await audit('{"mobile":"0911"}').run()
    await refused(audit('not json'), /CHECK|JSON/i)
  })
})

describe('accounts, sessions and suspension', () => {
  const session = (accountId: number, n: number) =>
    insert('sessions', { account_id: accountId, token_hash: String(n).padStart(64, '0'), expires_at: now() + 3600 })
  const sessions = (accountId: number) => scalar('SELECT count(*) FROM sessions WHERE account_id = ?', accountId)
  const status = (value: string) => sql('UPDATE lenders SET status = ? WHERE id = ?', value, l1.id).run()

  it('keeps temporary passwords temporary until the password changes', async () => {
    await refused(
      sql('UPDATE accounts SET must_change_password = 0, temp_expires_at = NULL WHERE id = ?', l1.accountId),
      'needs a new password',
    )
  })

  it('ends sessions on a password or email change', async () => {
    for (const [n, change] of ["password_hash = hex(randomblob(32))", "email = 'new@example.com'"].entries()) {
      await session(l1.borrowerAccountId, n + 1).run()
      await sql(`UPDATE accounts SET ${change} WHERE id = ?`, l1.borrowerAccountId).run()
      expect(await sessions(l1.borrowerAccountId)).toBe(0)
    }
  })

  it('locks a suspended lender out but not its borrowers', async () => {
    await session(l1.accountId, 1).run()
    await session(l1.borrowerAccountId, 2).run()
    await status('suspended')
    expect(await sessions(l1.accountId)).toBe(0)
    expect(await sessions(l1.borrowerAccountId)).toBe(1)
    await refused(session(l1.accountId, 3), 'cannot sign in')
    await refused(await eventStatement(l1, loan1, {}), 'suspended')
    await refusedBatch(loanStatements(l1).statements, 'suspended')
    await refused(sql("UPDATE borrowers SET name = 'z' WHERE id = ?", l1.borrowerId), 'suspended')
    await session(l1.borrowerAccountId, 4).run()
    await sql(
      `UPDATE accounts SET password_hash = hex(randomblob(32)), must_change_password = 0, temp_expires_at = NULL
       WHERE id = ?`,
      l1.borrowerAccountId,
    ).run()
    await status('active')
    await makeEvent(l1, loan1, {})
  })

  it('keeps one admin and unique emails, ignoring case', async () => {
    await insert('accounts', accountRow('admin', 'admin@example.com', null)).run()
    await refused(insert('accounts', accountRow('admin', 'boss@example.com', null)), 'already exists')
    await refused(
      insert('accounts', accountRow('borrower', 'B.TAMA23@example.com', l1.id, l1.borrowerId + 100)),
      'already exists',
    )
  })
})
