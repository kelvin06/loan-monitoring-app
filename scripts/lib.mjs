// Shared by the owner scripts: the database through `wrangler d1`, and the app secret.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import { isUsableSecret, SECRET_MIN } from '../src/worker/credentials.mjs'

export const root = fileURLToPath(new URL('..', import.meta.url))
export const testRunConfig = join(root, 'test-run', 'wrangler.jsonc')
export const testRunState = join(root, 'test-run', '.wrangler', 'state')

const require = createRequire(import.meta.url)
const wrangler = join(dirname(require.resolve('wrangler/package.json')), 'bin', 'wrangler.js')

/** A problem to show the person running the script, without a stack trace. */
export class Refused extends Error {}

/** The fake value of the test run mode, read from its config. */
export function testRunSecret() {
  return /"APP_SECRET":\s*"([^"]+)"/.exec(readFileSync(testRunConfig, 'utf8'))[1]
}

/**
 * Which database to use and which secret goes with it.
 * - remote: the deployed database; the secret must be given as APP_SECRET, the same value the Worker
 *   has, so that the local secret file is never used for it.
 * - default: the dev database; the secret is APP_SECRET from the environment, else from .dev.vars.
 * - testRun: the test run database and its fake secret.
 * - persistTo: another local database folder; the secret must be given as APP_SECRET, so a throwaway
 *   database never causes the owner's secret file to be opened.
 */
export function target({ testRun = false, persistTo, remote = false } = {}) {
  if (remote && (testRun || persistTo)) throw new Refused('Use --remote on its own.')
  if (testRun && persistTo) throw new Refused('Use --test-run or --persist-to, not both.')
  if (testRun) {
    return { config: testRunConfig, persistTo: testRunState, secret: testRunSecret(), name: 'test run database' }
  }
  let secret = process.env.APP_SECRET
  if (secret === undefined) {
    if (persistTo) throw new Refused('--persist-to needs APP_SECRET set in the environment.')
    if (remote) throw new Refused('--remote needs APP_SECRET set in the environment.')
    try {
      secret = parseEnv(readFileSync(join(root, '.dev.vars'), 'utf8')).APP_SECRET
    } catch {
      throw new Refused('There is no readable .dev.vars file. Create it first (README.md, "The secret").')
    }
  }
  if (!isUsableSecret(secret)) throw new Refused(`APP_SECRET must have at least ${SECRET_MIN} characters.`)
  if (remote) return { config: join(root, 'wrangler.jsonc'), remote, secret, name: 'deployed database (Cloudflare)' }
  return persistTo
    ? { config: testRunConfig, persistTo: resolve(persistTo), secret, name: resolve(persistTo) }
    : { config: join(root, 'wrangler.jsonc'), secret, name: 'local dev database (.wrangler/)' }
}

export function d1(where, ...args) {
  const location = [where.remote ? '--remote' : '--local', '--config', where.config]
  if (where.persistTo) location.push('--persist-to', where.persistTo)
  try {
    return execFileSync(process.execPath, [wrangler, 'd1', ...args, ...location], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
    })
  } catch (error) {
    const output = `${error.stdout ?? ''}\n${error.stderr ?? ''}`
    if (output.includes('no such table')) {
      throw new Refused('The database has no tables yet. Apply the migrations first (npm run db:migrate).')
    }
    throw new Refused(`The database refused the command:\n${output.trim()}`)
  }
}

/** The rows of one read-only statement. Never put a typed value in `sql`. */
export function query(where, sql) {
  return JSON.parse(d1(where, 'execute', 'loan-app', '--json', '--command', sql))[0].results
}

/**
 * Runs statements as one transaction (wrangler sends a local file as one D1 batch). They go through a
 * file so that hashes do not appear in the process arguments; the file is removed at once.
 */
export function write(where, statements) {
  const folder = mkdtempSync(join(tmpdir(), 'loan-app-sql-'))
  try {
    const file = join(folder, 'write.sql')
    writeFileSync(file, `${statements.join(';\n')};\n`, { mode: 0o600 })
    d1(where, 'execute', 'loan-app', '--file', file)
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
  }
}

/** A text value as SQL. Written as hex, so nothing in it can end the literal or start a statement. */
export function text(value) {
  return `CAST(X'${Buffer.from(value, 'utf8').toString('hex')}' AS TEXT)`
}

/** Runs a script's main function and turns a Refused into a message and exit code 1. */
export async function run(main) {
  try {
    await main()
  } catch (error) {
    if (!(error instanceof Refused) && !error?.code?.startsWith?.('ERR_PARSE_ARGS')) throw error
    console.error(error.message)
    process.exitCode = 1
  }
}
