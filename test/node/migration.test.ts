// Applies the migration with the same command a developer runs, into a throwaway folder.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../..', import.meta.url))
const require = createRequire(import.meta.url)
const wrangler = join(dirname(require.resolve('wrangler/package.json')), 'bin', 'wrangler.js')
let state: string

function d1(...args: string[]): string {
  return execFileSync(process.execPath, [wrangler, 'd1', ...args, '--local', '--persist-to', state], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
  })
}

beforeAll(() => {
  state = mkdtempSync(join(tmpdir(), 'loan-app-d1-'))
})
afterAll(() => rmSync(state, { recursive: true, force: true, maxRetries: 5 }))

describe('wrangler d1 migrations apply --local', () => {
  it('applies once and creates every table, index and trigger', () => {
    d1('migrations', 'apply', 'loan-app')
    expect(d1('migrations', 'apply', 'loan-app')).toContain('No migrations to apply')

    const migration = readFileSync(join(root, 'migrations', '0001_init.sql'), 'utf8')
    const declared = [...migration.matchAll(/^CREATE (?:UNIQUE )?(TABLE|INDEX|TRIGGER) (\w+)/gm)]
      .map((m) => `${m[1]!.toLowerCase()} ${m[2]}`)
      .sort()

    const output = d1(
      'execute',
      'loan-app',
      '--json',
      '--command',
      `SELECT type || ' ' || name AS object FROM sqlite_master
       WHERE sql IS NOT NULL AND name <> 'd1_migrations' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%'`,
    )
    const [result] = JSON.parse(output) as [{ results: { object: string }[] }]
    expect(result.results.map((r) => r.object).sort()).toEqual(declared)
  })
})
