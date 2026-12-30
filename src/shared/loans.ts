// Limits and rules of a loan (docs/loan-rules.md), for the Worker and the web app. The money rules are
// in the calculation engine.
import { hasVisible } from './text'

/** The release date is at most this many years before today in Manila. */
export const RELEASE_YEARS_MAX = 5
export const CANCEL_REASON_MAX = 500

/**
 * A cancel reason as it is stored (line breaks as \n, then trimmed), or null if it cannot be: 1 to 500
 * code points, at least one visible, no control or bidi characters other than line breaks, and no half
 * of a character.
 */
export function cleanedCancelReason(typed: string): string | null {
  const reason = typed.replace(/\r\n?/g, '\n').trim()
  if (!hasVisible(reason) || [...reason].length > CANCEL_REASON_MAX) return null
  return /[\p{Cs}\p{Bidi_Control}]|(?!\n)\p{Cc}/u.test(reason) ? null : reason
}
