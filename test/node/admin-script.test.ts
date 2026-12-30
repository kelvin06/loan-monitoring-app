// The owner's admin script, run as a command against a throwaway local database with a fake secret.
// APP_SECRET is always passed, so the script never looks for the owner's secret file.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hashPassword, throttleKey } from '../../src/worker/credentials.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const require = createRequire(import.meta.url)
const wrangler = join(dirname(require.resolve('wrangler/package.json')), 'bin', 'wrangler.js')
const secret = 'fake-admin-script-test-value-0123456789'
let state: string
/** The script's own temp folder here: the system one is shared with every other run on this machine. */
let temp: string

const base = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }

function d1(...args: string[]): string {
  return execFileSync(
    process.execPath,
    [wrangler, 'd1', ...args, '--local', '--config', 'test-run/wrangler.jsonc', '--persist-to', state],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: base },
  )
}

function rows(sql: string): Record<string, unknown>[] {
  const [result] = JSON.parse(d1('execute', 'loan-app', '--json', '--command', sql)) as [
    { results: Record<string, unknown>[] },
  ]
  return result.results
}

function admin(args: string[], env: NodeJS.ProcessEnv = { ...base, APP_SECRET: secret }) {
  return spawnSync(process.execPath, ['scripts/admin.mjs', ...args, '--persist-to', state], {
    cwd: root,
    encoding: 'utf8',
    env: { ...env, TEMP: temp, TMP: temp, TMPDIR: temp },
  })
}

const printed = (output: string) => /^Temporary password: (\S+)$/m.exec(output)![1]!
const sqlFolders = () => readdirSync(temp).filter((name) => name.startsWith('loan-app-sql-'))

async function matches(password: string) {
  const [row] = rows("SELECT password_hash, password_salt, hash_cost FROM accounts WHERE role = 'admin'")
  const hash = await hashPassword(secret, password, row!.password_salt as string, row!.hash_cost as number)
  return hash === row!.password_hash
}

beforeAll(() => {
  state = mkdtempSync(join(tmpdir(), 'loan-app-admin-'))
  temp = mkdtempSync(join(tmpdir(), 'loan-app-admin-temp-'))
  d1('migrations', 'apply', 'loan-app')
})
afterAll(() => {
  for (const folder of [state, temp]) rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
})

// The steps build on each other.
describe('scripts/admin.mjs', () => {
  const email = "o'brien;drop--table@example.com"
  let first: string

  it('refuses bad input and writes nothing', () => {
    for (const args of [
      ['create'],
      ['create', '--email', 'not-an-address'],
      ['create', '--email', 'a b@example.com'],
      ['create', '--email', 'ñ@example.com'],
      ['create', '--email', 'a@example.com', '--remote'],
      ['reset', '--email', 'a@example.com'],
      ['reset'],
      ['delete'],
    ]) {
      const result = admin(args)
      expect([args, result.status]).toEqual([args, 1])
      expect(result.stdout).not.toContain('Temporary password')
    }
    expect(rows('SELECT id FROM accounts')).toEqual([])
  })

  it('needs the secret for another database, and a long enough one', () => {
    const without = { ...base }
    delete (without as NodeJS.ProcessEnv).APP_SECRET
    expect(admin(['create', '--email', 'a@example.com'], without).stderr).toContain('needs APP_SECRET')
    const short = admin(['create', '--email', 'a@example.com'], { ...base, APP_SECRET: 'short' })
    expect(short.status).toBe(1)
    expect(short.stderr).toContain('at least 32')
    expect(rows('SELECT id FROM accounts')).toEqual([])
  })

  it('creates the one admin with a temporary password shown once', async () => {
    const result = admin(['create', '--email', email])
    expect(result.status).toBe(0)
    first = printed(result.stdout)
    expect(result.stdout.split(first)).toHaveLength(2)
    expect(first).toMatch(/^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/)
    expect(await matches(first)).toBe(true)
    expect(sqlFolders()).toEqual([])

    const [row] = rows('SELECT * FROM accounts')
    expect(row).toMatchObject({ role: 'admin', email, lender_id: null, must_change_password: 1 })
    expect((row!.temp_expires_at as number) - (row!.password_set_at as number)).toBe(604800)
    expect(JSON.stringify(row)).not.toContain(first)
    expect(rows('SELECT actor_account_id, action, lender_id, record_type, record_id, new_values FROM audit_log'))
      .toEqual([
        {
          actor_account_id: null,
          action: 'admin.create',
          lender_id: null,
          record_type: 'admin',
          record_id: row!.id,
          new_values: null,
        },
      ])

    const again = admin(['create', '--email', 'second@example.com'])
    expect(again.status).toBe(1)
    expect(again.stderr).toContain('already an admin')
  })

  it('resets the password, ends sessions and clears that lockout in one go', async () => {
    const lockout = await throttleKey(secret, 'account', '', email)
    const other = 'a'.repeat(64)
    d1(
      'execute',
      'loan-app',
      '--command',
      `INSERT INTO sessions (account_id, token_hash, expires_at)
         SELECT id, '${'b'.repeat(64)}', 4000000000 FROM accounts;
       INSERT INTO sign_in_throttle VALUES ('${lockout}', 'account', 5, 1, 4000000000);
       INSERT INTO sign_in_throttle VALUES ('${other}', 'account', 5, 1, 4000000000);`,
    )

    const result = admin(['reset'])
    expect(result.status).toBe(0)
    const second = printed(result.stdout)
    expect(second).not.toBe(first)
    expect(await matches(second)).toBe(true)
    expect(await matches(first)).toBe(false)

    const [row] = rows('SELECT * FROM accounts')
    expect(row).toMatchObject({ must_change_password: 1, password_reset_at: row!.password_set_at })
    expect(rows('SELECT id FROM sessions')).toEqual([])
    expect(rows('SELECT key_hash FROM sign_in_throttle')).toEqual([{ key_hash: other }])
    expect(rows('SELECT action FROM audit_log ORDER BY id')).toEqual([
      { action: 'admin.create' },
      { action: 'admin.reset' },
    ])
  })
})
