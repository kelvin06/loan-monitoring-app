// Creates the one admin account, or gives it a new temporary password. Local database unless --remote.
//
//   node scripts/admin.mjs create --email you@example.com
//   node scripts/admin.mjs reset
//
// Either takes --test-run (the test run database), --persist-to <folder> or --remote (the deployed
// database). The last two need APP_SECRET set.
// The password is printed once and only its hash is stored.
import { parseArgs } from 'node:util'
import {
  newPasswordHash,
  newTemporaryPassword,
  normaliseLogin,
  TEMP_PASSWORD_SECONDS,
  throttleKey,
} from '../src/worker/credentials.mjs'
import { query, Refused, run, target, text, write } from './lib.mjs'

const usage =
  'Use: node scripts/admin.mjs create --email <address> | reset  [--test-run | --persist-to <folder> | --remote]'

await run(async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      email: { type: 'string' },
      'test-run': { type: 'boolean' },
      'persist-to': { type: 'string' },
      remote: { type: 'boolean' },
    },
  })
  const [action, ...extra] = positionals
  if (!['create', 'reset'].includes(action) || extra.length) throw new Refused(usage)

  const email = values.email?.trim()
  if (action === 'create' && !(email && email.length <= 254 && /^[!-~]+@[!-~]+$/.test(email))) {
    throw new Refused('Give an email address in plain ASCII without spaces: --email you@example.com')
  }
  if (action === 'reset' && email !== undefined) throw new Refused('reset keeps the admin email: leave out --email.')

  const where = target({
    testRun: values['test-run'],
    persistTo: values['persist-to'],
    remote: values.remote,
  })
  const [admin] = query(where, "SELECT id, email FROM accounts WHERE role = 'admin'")
  if (action === 'create' && admin) throw new Refused(`There is already an admin (${admin.email}). Use: reset`)
  if (action === 'reset' && !admin) throw new Refused('There is no admin yet. Use: create --email <address>')

  const password = newTemporaryPassword()
  const stored = await newPasswordHash(where.secret, password)
  const now = Math.floor(Date.now() / 1000)
  const expires = now + TEMP_PASSWORD_SECONDS
  // Only if the change above it in the same batch is in place.
  const audit = (name) =>
    `INSERT INTO audit_log (at, actor_account_id, action, lender_id, record_type, record_id)
     SELECT ${now}, NULL, '${name}', NULL, 'admin', id FROM accounts
     WHERE role = 'admin' AND password_hash = '${stored.hash}'`

  if (action === 'create') {
    const taken = query(
      where,
      `SELECT count(*) AS n FROM accounts WHERE role = 'lender' AND email = ${text(email)}`,
    )[0].n
    if (taken) throw new Refused('A lender already uses that email. Choose another.')
    write(where, [
      `INSERT INTO accounts (role, email, password_hash, password_salt, hash_algorithm, hash_cost,
         must_change_password, temp_expires_at, password_set_at)
       VALUES ('admin', ${text(email)}, '${stored.hash}', '${stored.salt}', '${stored.algorithm}', ${stored.cost},
         1, ${expires}, ${now})`,
      audit('admin.create'),
    ])
  } else {
    const login = normaliseLogin('', admin.email)
    const lockout = await throttleKey(where.secret, 'account', login.code, login.email)
    // A trigger ends every session of the account when the hash changes.
    write(where, [
      `UPDATE accounts SET password_hash = '${stored.hash}', password_salt = '${stored.salt}',
         hash_algorithm = '${stored.algorithm}', hash_cost = ${stored.cost}, must_change_password = 1,
         temp_expires_at = ${expires}, password_set_at = ${now}, password_reset_at = ${now}
       WHERE role = 'admin'`,
      audit('admin.reset'),
      `DELETE FROM sign_in_throttle WHERE kind = 'account' AND key_hash = '${lockout}'`,
    ])
  }

  console.log(`Database: ${where.name}`)
  console.log(`Admin email: ${action === 'create' ? email : admin.email}`)
  console.log(`Temporary password: ${password}`)
  console.log('It is shown only now, works for 7 days, and must be changed at the first sign-in.')
})
