// Rebuilds the test run database with invented accounts and prints their passwords, new on every run.
// It only ever touches test-run/.wrangler/. Stop `npm run dev:test-run` first.
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  newPasswordHash,
  newTemporaryPassword,
  TEMP_PASSWORD_SECONDS,
} from '../src/worker/credentials.mjs'
import { manilaToday, seedLoanStatements } from './seed-loans.mjs'
import { d1, root, run, target, text, write } from './lib.mjs'

await run(async () => {
  rmSync(join(root, 'test-run', '.wrangler'), { recursive: true, force: true, maxRetries: 5 })
  const where = target({ testRun: true })
  d1(where, 'migrations', 'apply', 'loan-app')

  const now = Math.floor(Date.now() / 1000)
  const expiredAt = now - TEMP_PASSWORD_SECONDS - 3600
  const today = manilaToday(now)
  const statements = []
  const logins = []

  const lenderId = (code) => `(SELECT id FROM lenders WHERE code = '${code}')`

  /** state: 'ready', 'temporary' or 'expired'. */
  async function account(role, email, state, code, note, borrowerKey) {
    const password = newTemporaryPassword()
    const stored = await newPasswordHash(where.secret, password)
    const setAt = state === 'expired' ? expiredAt : now
    const lender = code ? lenderId(code) : 'NULL'
    const borrower = borrowerKey
      ? `(SELECT id FROM borrowers WHERE lender_id = ${lender} AND request_key = '${borrowerKey}')`
      : 'NULL'
    // A lender or borrower account has to start temporary; a ready one gets its hash in a second step.
    const first = state === 'ready' ? 'f'.repeat(64) : stored.hash
    statements.push(
      `INSERT INTO accounts (role, lender_id, borrower_id, email, password_hash, password_salt, hash_algorithm,
         hash_cost, must_change_password, temp_expires_at, password_set_at)
       VALUES ('${role}', ${lender}, ${borrower}, ${text(email)}, '${first}', '${stored.salt}',
         '${stored.algorithm}', ${stored.cost}, 1, ${setAt + TEMP_PASSWORD_SECONDS}, ${setAt})`,
    )
    if (state === 'ready') {
      statements.push(
        `UPDATE accounts SET password_hash = '${stored.hash}', must_change_password = 0, temp_expires_at = NULL
         WHERE email = ${text(email)} AND lender_id IS ${lender} AND role = '${role}'`,
      )
    }
    logins.push({ role, 'lender code': role === 'borrower' ? code : '', email, password, note })
  }

  function lender(code, name) {
    statements.push(
      `INSERT INTO lenders (code, name, request_key) VALUES ('${code}', ${text(name)}, 'seed-lender-${code}')`,
    )
  }

  async function borrower(code, name, email, state, note, address) {
    const key = `seed-${code}-${name.split(' ')[0]}`
    statements.push(
      `INSERT INTO borrowers (lender_id, name, mobile, address, request_key)
       VALUES (${lenderId(code)}, ${text(name)}, '0900 000 0000', ${address ? text(address) : 'NULL'}, '${key}')`,
    )
    await account('borrower', email, state, code, note, key)
  }

  await account('admin', 'admin@example.com', 'ready', null, '')

  lender('DEMA23', 'Demo Lending')
  await account('lender', 'lender@example.com', 'ready', 'DEMA23', 'Demo Lending')
  await borrower('DEMA23', 'Ana Sample', 'ana@example.com', 'ready', '', '1 Sample Street, Invented City')
  await borrower('DEMA23', 'Ben Sample', 'ben@example.com', 'temporary', 'must change password')
  await borrower('DEMA23', 'Cora Sample', 'cora@example.com', 'expired', 'temporary password expired')
  await borrower('DEMA23', 'Dino Sample', 'dino@example.com', 'temporary', 'no loans')
  statements.push(...seedLoanStatements(today, 'DEMA23'))

  lender('NEWB23', 'New Lending')
  await account('lender', 'new@example.com', 'temporary', 'NEWB23', 'must change password')

  lender('SHUT23', 'Closed Lending')
  await account('lender', 'closed@example.com', 'ready', 'SHUT23', 'suspended lender')
  await borrower('SHUT23', 'Ana Other', 'ana@example.com', 'ready', 'borrower of a suspended lender')
  // A suspended lender can be given no new loan, so its loan goes in first.
  statements.push(...seedLoanStatements(today, 'SHUT23'))
  statements.push(`UPDATE lenders SET status = 'suspended' WHERE code = 'SHUT23'`)

  lender('NEAT23', 'Second Lending')
  await account('lender', 'second@example.com', 'ready', 'NEAT23', 'no borrowers, password never reset')

  lender('PAST23', 'Past Lending')
  await account('lender', 'past@example.com', 'expired', 'PAST23', 'temporary password expired: reset it')

  // Enough borrowers for a second page. They share one temporary password, which is not shown.
  lender('MANY23', 'Many Lending')
  await account('lender', 'many@example.com', 'ready', 'MANY23', '55 borrowers, for paging')
  const shared = await newPasswordHash(where.secret, newTemporaryPassword())
  for (let n = 1; n <= 55; n++) {
    const number = String(n).padStart(2, '0')
    const key = `seed-MANY23-${number}`
    statements.push(
      `INSERT INTO borrowers (lender_id, name, mobile, request_key)
       VALUES (${lenderId('MANY23')}, 'Borrower ${number}', '0900 000 00${number}', '${key}')`,
      `INSERT INTO accounts (role, lender_id, borrower_id, email, password_hash, password_salt, hash_algorithm,
         hash_cost, must_change_password, temp_expires_at, password_set_at)
       SELECT 'borrower', lender_id, id, 'borrower${number}@example.com', '${shared.hash}', '${shared.salt}',
         '${shared.algorithm}', ${shared.cost}, 1, ${now + TEMP_PASSWORD_SECONDS}, ${now}
       FROM borrowers WHERE request_key = '${key}'`,
    )
  }

  // Demo Lending has saved settings; the other lenders have never saved any.
  statements.push(
    `INSERT INTO lender_settings (lender_id, method, rate_bp, penalty_bp, grace_days)
     VALUES (${lenderId('DEMA23')}, 'diminishing', 350, 500, 3)`,
    `INSERT INTO lender_setting_fees (lender_id, position, name, kind, amount_centavos, percent_bp)
     VALUES (${lenderId('DEMA23')}, 1, 'Processing fee', 'percent', NULL, 250),
       (${lenderId('DEMA23')}, 2, 'Document fee', 'fixed', 15000, NULL)`,
  )

  // So that one lender has a "last reset" to show.
  statements.push(
    `UPDATE accounts SET password_reset_at = ${now - 3 * 24 * 60 * 60}
     WHERE role = 'lender' AND lender_id = ${lenderId('DEMA23')}`,
  )

  write(where, statements)
  console.log('Test run database rebuilt. Invented accounts (passwords are new on every run):')
  console.table(logins)
})
