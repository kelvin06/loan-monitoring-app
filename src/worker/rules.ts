// Rules shared by the people a signed-in person manages: lenders (lenders.ts) and borrowers (borrowers.ts).
import type { ApiErrorCode } from '../shared/api'
import { hasVisible } from '../shared/text'
import { newTemporaryPassword, passwordLength, TEMP_PASSWORD_SECONDS } from './credentials.mjs'

export const NAME_MAX = 100
export const EMAIL_MAX = 254

export type Result<T> = { ok: true; data: T } | { ok: false; code: ApiErrorCode; message?: string; loanId?: number }

export const done = <T>(data: T): Result<T> => ({ ok: true, data })
export const fail = (code: ApiErrorCode, message?: string, loanId?: number): Result<never> => ({
  ok: false,
  code,
  message,
  loanId,
})

export function cleanedName(typed: string): Result<string> {
  const name = typed.trim()
  // Control characters, and halves of a character, which the database cannot store as typed.
  // Bidi controls would reorder the text around the name. Other format characters stay: emoji join with one.
  if (/\p{Bidi_Control}/u.test(name)) return fail('invalid_name', 'Remove hidden text-direction characters from the name.')
  if (!hasVisible(name) || passwordLength(name) > NAME_MAX || /[\p{Cc}\p{Cs}]/u.test(name)) return fail('invalid_name')
  return done(name)
}

/** The same rule as scripts/admin.mjs: SQLite ignores case only for ASCII. */
export function cleanedEmail(typed: string): Result<string> {
  const email = typed.trim()
  if (email.length > EMAIL_MAX || !/^[!-~]+@[!-~]+$/.test(email)) return fail('invalid_email')
  return done(email)
}

export const isRequestKey = (key: string) => /^[!-~]{8,64}$/.test(key)

export function temporary(now: number) {
  return { password: newTemporaryPassword(), expiresAt: now + TEMP_PASSWORD_SECONDS }
}
