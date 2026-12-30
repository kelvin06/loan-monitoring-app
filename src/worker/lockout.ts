// Lockout (docs/data-model.md, "Sign-in and passwords"). An attempt is counted before the password is
// verified; a correct password takes it back.
import { normaliseLogin, throttleKey } from './credentials.mjs'
import { countAttempt, forgiveAttempt } from './data'

export const ACCOUNT_LIMIT = 5
export const SOURCE_LIMIT = 20
export const LOCK_SECONDS = 15 * 60

/** Requests without an address share one counter. */
export const UNKNOWN_SOURCE = 'unknown'

/**
 * The address a lockout counts against. Only CF-Connecting-IP is read: Cloudflare sets it, and every
 * other header can be typed by the caller. An IPv6 address counts as its /64.
 */
export function sourceOf(headers: Headers): string {
  const address = headers.get('cf-connecting-ip')?.trim().toLowerCase() ?? ''
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return address
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address)
  if (mapped) return mapped[1]!
  return ipv6Prefix(address) ?? UNKNOWN_SOURCE
}

/** The first four groups of an IPv6 address, written one way. */
function ipv6Prefix(address: string): string | null {
  const halves = address.split('::')
  if (!address.includes(':') || halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves[1] ? halves[1].split(':') : []
  const groups =
    halves.length === 2 ? [...head, ...Array<string>(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head
  if (groups.length < 8 || !groups.slice(0, 4).every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null
  return `${groups.slice(0, 4).map((g) => Number.parseInt(g, 16).toString(16)).join(':')}::/64`
}

/**
 * Counts an attempt on a login. Answers null when the source or the account is locked, otherwise the
 * function to call once the password has proved correct.
 */
export async function takeAttempt(
  db: D1Database,
  attempt: { secret: string; lenderCode: string; email: string; source: string; now: number },
): Promise<(() => Promise<void>) | null> {
  const { secret, now } = attempt
  const { code, email } = normaliseLogin(attempt.lenderCode, attempt.email)
  const accountKey = await throttleKey(secret, 'account', code, email)
  const sourceKey = await throttleKey(secret, 'source', attempt.source)

  // Source first: a locked source must not be able to go on locking other people's accounts.
  const source = await countAttempt(db, {
    kind: 'source',
    keyHash: sourceKey,
    limit: SOURCE_LIMIT,
    window: LOCK_SECONDS,
    now,
  })
  if (source.failures > SOURCE_LIMIT) return null

  const account = await countAttempt(db, {
    kind: 'account',
    keyHash: accountKey,
    limit: ACCOUNT_LIMIT,
    window: LOCK_SECONDS,
    now,
  })
  if (account.failures > ACCOUNT_LIMIT) return null

  return () =>
    forgiveAttempt(db, {
      accountKey,
      sourceKey,
      sourceFirstFailureAt: source.firstFailureAt,
      sourceLimit: SOURCE_LIMIT,
    })
}
