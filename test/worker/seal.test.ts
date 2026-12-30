// The deferred foreign key from loans to loan_seals, which fails at commit.
// It has its own file because that failure resets the local database object, and
// reset() in a later test of the same file then leaves the old rows behind.
import { applyD1Migrations, env, reset } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vitest'
import { loanStatements, makeLender, makeLoan, scalar } from './seed'

beforeAll(async () => {
  await reset()
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

describe('a loan saved without its seal', () => {
  it('is refused at commit, leaves nothing, and later writes still work', async () => {
    const lender = await makeLender('TAMA23')
    const rows = () =>
      scalar(
        `SELECT (SELECT count(*) FROM loans) + (SELECT count(*) FROM loan_fees)
              + (SELECT count(*) FROM instalments)`,
      )

    // No message is matched: the runtime answers "internal error" for this failure.
    await expect(env.DB.batch(loanStatements(lender, { seal: false }).statements)).rejects.toThrow()
    expect(await rows()).toBe(0)

    // Control: the same batch with its seal commits (1 loan, 1 fee, 6 instalments).
    await makeLoan(lender)
    expect(await rows()).toBe(8)
  })
})
