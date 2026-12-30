// Limits and rules of a lender's loan defaults (docs/loan-rules.md), for the Worker and the web app.
// A new loan uses the same fee rules.
import { hasVisible } from './text'

export const RATE_BP_MAX = 2000
export const PENALTY_BP_MAX = 2500
export const GRACE_DAYS_MAX = 30
export const FEES_MAX = 10
export const PERCENT_FEE_BP_MAX = 10_000
/** A fee has to stay below the principal, which is at most PHP 1,000,000.00. */
export const FIXED_FEE_CENTAVOS_MAX = 99_999_999
export const FEE_NAME_MAX = 60

/**
 * A fee name as it is stored (trimmed), or null if it cannot be: 1 to 60 code points, at least one
 * visible, no control, line-break or bidi characters and no half of a character.
 */
export function cleanedFeeName(typed: string): string | null {
  const name = typed.trim()
  if (!hasVisible(name) || [...name].length > FEE_NAME_MAX) return null
  return /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(name) ? null : name
}

/**
 * Two cleaned names with the same key are the same name, so that look-alikes are refused: letter case,
 * invisible characters, how an accented letter is encoded and the width or number of spaces are all
 * ignored. For comparing only; a name is stored as typed.
 */
export const feeNameKey = (name: string) =>
  name
    // The blank braille pattern looks like a space.
    .replace(/\u2800/g, ' ')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .toUpperCase()
    .toLowerCase()
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
