// A lender's loan defaults: the rules. HTTP is in routes/settings.ts, SQL in data.ts.
import type { ApiErrorCode, LenderSettings, SaveSettingsResponse, SettingFee } from '../shared/api'
import {
  cleanedFeeName,
  feeNameKey,
  FEES_MAX,
  FIXED_FEE_CENTAVOS_MAX,
  GRACE_DAYS_MAX,
  PENALTY_BP_MAX,
  PERCENT_FEE_BP_MAX,
  RATE_BP_MAX,
} from '../shared/settings'
import { writeSettings, type Ctx } from './data'
import { done, fail, type Result } from './rules'

/** A fraction is refused, never rounded; so is anything too large to be exact. */
const within = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max

const MESSAGES = {
  invalid_fee_name: 'enter a name of 1 to 60 characters that can be seen.',
  duplicate_fee_name: 'another fee already has this name.',
  invalid_fee_amount: 'enter an amount from PHP 0.01 to 999,999.99.',
  invalid_fee_percent: 'enter a percent from 0.01% to 100%, with at most two decimals.',
} satisfies Partial<Record<ApiErrorCode, string>>

const failFee = (code: keyof typeof MESSAGES, index: number) => fail(code, `Fee ${index + 1}: ${MESSAGES[code]}`)

/** The fees as they will be stored, or why they cannot be. A new loan uses the same rule. */
export function cleanedFees(sent: unknown[]): Result<SettingFee[]> {
  if (sent.length > FEES_MAX) return fail('too_many_fees')
  const fees: SettingFee[] = []
  const names = new Set<string>()
  for (const [index, item] of sent.entries()) {
    if (typeof item !== 'object' || item === null) return fail('invalid_request')
    const { name, kind, amountCentavos, percentBp } = item as Record<string, unknown>
    if (typeof name !== 'string' || (kind !== 'fixed' && kind !== 'percent')) return fail('invalid_request')
    const [value, other] = kind === 'fixed' ? [amountCentavos, percentBp] : [percentBp, amountCentavos]
    if (typeof value !== 'number' || other !== undefined) return fail('invalid_request')

    const cleaned = cleanedFeeName(name)
    if (cleaned === null) return failFee('invalid_fee_name', index)
    if (names.has(feeNameKey(cleaned))) return failFee('duplicate_fee_name', index)
    names.add(feeNameKey(cleaned))

    if (kind === 'fixed') {
      if (!within(value, 1, FIXED_FEE_CENTAVOS_MAX)) return failFee('invalid_fee_amount', index)
      fees.push({ name: cleaned, kind, amountCentavos: value })
    } else {
      if (!within(value, 1, PERCENT_FEE_BP_MAX)) return failFee('invalid_fee_percent', index)
      fees.push({ name: cleaned, kind, percentBp: value })
    }
  }
  return done(fees)
}

/** The request body as settings. Only the fields named here are kept. */
function cleaned(body: Record<string, unknown>): Result<LenderSettings> {
  const { method, rateBp, penaltyBp, graceDays, fees } = body
  if (
    typeof method !== 'string' ||
    typeof rateBp !== 'number' ||
    typeof penaltyBp !== 'number' ||
    typeof graceDays !== 'number' ||
    !Array.isArray(fees)
  ) {
    return fail('invalid_request')
  }
  if (method !== 'flat' && method !== 'diminishing') return fail('invalid_method')
  if (!within(rateBp, 0, RATE_BP_MAX)) return fail('invalid_rate')
  if (!within(penaltyBp, 0, PENALTY_BP_MAX)) return fail('invalid_penalty')
  if (!within(graceDays, 0, GRACE_DAYS_MAX)) return fail('invalid_grace_days')
  const checked = cleanedFees(fees)
  if (!checked.ok) return checked
  return done({ method, rateBp, penaltyBp, graceDays, fees: checked.data })
}

export async function saveSettings(
  db: D1Database,
  ctx: Ctx,
  body: Record<string, unknown>,
  now: number,
): Promise<Result<SaveSettingsResponse>> {
  const settings = cleaned(body)
  if (!settings.ok) return settings
  // False means the lender was suspended after the session was checked: the answer its ended session gets.
  if (!(await writeSettings(db, ctx, settings.data, now))) return fail('unauthorized')
  return done({ settings: settings.data })
}
