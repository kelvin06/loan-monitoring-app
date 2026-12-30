// The settings form: what is typed, what is sent and what is shown. Typed values become whole numbers
// (centavos, basis points, days) from their digits, never through a fraction. The Worker checks
// everything again. A new loan has the same fee rows.
import type { InterestMethod, LenderSettings, SettingFee } from '../shared/api'
import {
  cleanedFeeName,
  feeNameKey,
  FEE_NAME_MAX,
  FEES_MAX,
  FIXED_FEE_CENTAVOS_MAX,
  GRACE_DAYS_MAX,
  PENALTY_BP_MAX,
  PERCENT_FEE_BP_MAX,
  RATE_BP_MAX,
} from '../shared/settings'
import { hasVisible } from '../shared/text'
import type { ApiFailure } from './api'
import { pesos } from './format'

export interface FeeRow {
  /** Tells rows apart on screen; never sent. */
  key: number
  name: string
  kind: SettingFee['kind']
  value: string
}

/** By row key. */
export type FeeErrors = Record<number, { name?: string; value?: string }>

export interface SettingsForm {
  /** Empty until chosen: there is no preselected method. */
  method: InterestMethod | ''
  rate: string
  penalty: string
  grace: string
  fees: FeeRow[]
}

export interface SettingsErrors {
  method?: string
  rate?: string
  penalty?: string
  grace?: string
  /** About the fee list as a whole. */
  list?: string
  fees: FeeErrors
}

let lastKey = 0

export const feeRow = (name = '', kind: SettingFee['kind'] = 'fixed', value = ''): FeeRow => ({
  key: ++lastKey,
  name,
  kind,
  value,
})

/** 250 is "2.50". The digits are split as text. */
export function twoDecimals(hundredths: number): string {
  const digits = String(hundredths).padStart(3, '0')
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`
}

/**
 * Stored fees as the rows of a form. `rows` are those on screen, whose keys are kept so that a save does
 * not replace the fields under the person.
 */
export function feeRowsFrom(fees: SettingFee[], rows: FeeRow[] = []): FeeRow[] {
  return fees.map((fee, index) => {
    const value = fee.kind === 'fixed' ? pesos(fee.amountCentavos).slice(1) : twoDecimals(fee.percentBp)
    const row = feeRow(fee.name, fee.kind, value)
    return rows[index] ? { ...row, key: rows[index].key } : row
  })
}

/**
 * The form for what is stored; empty before the first save. `rows` are those on screen, whose keys
 * are kept so that a save does not replace the fields under the person.
 */
export function formFrom(saved: LenderSettings | null, rows: FeeRow[] = []): SettingsForm {
  if (!saved) return { method: '', rate: '', penalty: '', grace: '', fees: [] }
  return {
    method: saved.method,
    rate: twoDecimals(saved.rateBp),
    penalty: twoDecimals(saved.penaltyBp),
    grace: String(saved.graceDays),
    fees: feeRowsFrom(saved.fees, rows),
  }
}

/** What was typed, without the row keys: two forms that read the same have nothing to lose. */
export const typed = ({ method, rate, penalty, grace, fees }: SettingsForm) =>
  JSON.stringify([method, rate, penalty, grace, fees.map((fee) => [fee.name, fee.kind, fee.value])])

/**
 * "2.5" is 250. Digits with at most two decimals; commas, correctly grouped, only where `commas` says
 * so (peso amounts). Null for anything else.
 */
export function readHundredths(text: string, commas = false): number | null {
  const shape = commas ? /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/ : /^(\d+)(?:\.(\d{1,2}))?$/
  const match = shape.exec(text.trim())
  return match ? Number(match[1].replace(/,/g, '') + (match[2] ?? '').padEnd(2, '0')) : null
}

const MESSAGES = {
  method: 'Choose an interest method.',
  rate: 'The monthly rate must be from 0.00% to 20.00%.',
  penalty: 'The penalty must be from 0.00% to 25.00%.',
  grace: 'Grace days must be a whole number from 0 to 30.',
  list: 'A loan can have at most 10 fees. Remove a fee.',
  noName: 'Enter a name for this fee.',
  longName: `Use a name of ${FEE_NAME_MAX} characters or fewer.`,
  hiddenName: 'Remove the tab or other hidden characters from the name.',
  duplicateName: 'Another fee already has this name.',
  amount: 'Enter an amount from ₱0.01 to ₱999,999.99.',
  percent: 'Enter a percent from 0.01% to 100.00%.',
}

function percentError(text: string, max: number, missing: string, outside: string): string | undefined {
  if (!text.trim()) return missing
  const value = readHundredths(text)
  if (value === null) return 'Use digits with at most two decimals, such as 2.50.'
  if (value > max) return outside
}

function graceError(text: string): string | undefined {
  const days = text.trim()
  if (!days) return 'Enter the grace days, or 0 for none.'
  if (!/^\d+$/.test(days) || Number(days) > GRACE_DAYS_MAX) return MESSAGES.grace
}

function nameError(text: string, others: Set<string>): string | undefined {
  const name = cleanedFeeName(text)
  if (name === null) {
    if (!hasVisible(text)) return MESSAGES.noName
    return [...text.trim()].length > FEE_NAME_MAX ? MESSAGES.longName : MESSAGES.hiddenName
  }
  if (others.has(feeNameKey(name))) return MESSAGES.duplicateName
  others.add(feeNameKey(name))
}

function valueError({ kind, value }: FeeRow): string | undefined {
  if (!value.trim()) return kind === 'fixed' ? 'Enter the fee amount.' : 'Enter the fee percent.'
  const read = readHundredths(value, kind === 'fixed')
  if (read === null) {
    return `Use digits with at most two decimals, such as ${kind === 'fixed' ? '1,500.00' : '2.50'}.`
  }
  const max = kind === 'fixed' ? FIXED_FEE_CENTAVOS_MAX : PERCENT_FEE_BP_MAX
  if (read < 1 || read > max) return kind === 'fixed' ? MESSAGES.amount : MESSAGES.percent
}

/** What is wrong with the fee rows: with the list as a whole, and with each row. */
export function checkFees(rows: FeeRow[]): { list?: string; fees: FeeErrors } {
  const fees: FeeErrors = {}
  const names = new Set<string>()
  for (const fee of rows) {
    const name = nameError(fee.name, names)
    const value = valueError(fee)
    if (name || value) fees[fee.key] = { name, value }
  }
  return { list: rows.length > FEES_MAX ? MESSAGES.list : undefined, fees }
}

/**
 * The fee row errors still worth showing once the rows have gone from `before` to `after`. A row's own
 * error goes when its field is edited. A name error also goes when another row's new name, or its
 * removal, settles it.
 */
export function feeErrorsAfter(errors: FeeErrors, before: FeeRow[], after: FeeRow[]): FeeErrors {
  const now = checkFees(after).fees
  const was = new Map(before.map((fee) => [fee.key, fee]))
  const removed = before.some((fee) => !after.some((row) => row.key === fee.key))
  const renamed = after.some((fee) => was.has(fee.key) && was.get(fee.key)!.name !== fee.name)
  const left: FeeErrors = {}
  for (const fee of after) {
    const error = errors[fee.key]
    const old = was.get(fee.key)
    if (!error || !old) continue
    const settled = (renamed || removed) && error.name !== now[fee.key]?.name
    const name = old.name !== fee.name || settled ? undefined : error.name
    const value = old.value !== fee.value || old.kind !== fee.kind ? undefined : error.value
    if (name || value) left[fee.key] = { name, value }
  }
  return left
}

/** What is sent for rows that have passed `checkFees`. A fee carries the value of its kind only. */
export function feesFrom(rows: FeeRow[]): SettingFee[] {
  return rows.map((fee): SettingFee => {
    const name = cleanedFeeName(fee.name)!
    return fee.kind === 'fixed'
      ? { name, kind: 'fixed', amountCentavos: readHundredths(fee.value, true)! }
      : { name, kind: 'percent', percentBp: readHundredths(fee.value)! }
  })
}

/** A refusal about the fees, on the row it names or on the list; null if it is about something else. */
export function feeFailure({ code, message }: ApiFailure, rows: FeeRow[]): { list?: string; fees: FeeErrors } | null {
  if (code === 'too_many_fees') return { list: MESSAGES.list, fees: {} }
  // About one fee: the message starts "Fee N: ", counted in the order sent.
  const row = rows[Number(/^Fee (\d+): /.exec(message)?.[1]) - 1]
  if (!row) return null
  const fee = (error: { name?: string; value?: string }) => ({ fees: { [row.key]: error } })
  if (code === 'invalid_fee_name') return fee({ name: 'Enter a name of 1 to 60 characters that can be seen.' })
  if (code === 'duplicate_fee_name') return fee({ name: MESSAGES.duplicateName })
  if (code === 'invalid_fee_amount') return fee({ value: MESSAGES.amount })
  if (code === 'invalid_fee_percent') return fee({ value: MESSAGES.percent })
  return null
}

/** Every problem at once, or what to send if there is none. */
export function checkSettings(form: SettingsForm): { errors: SettingsErrors; request: LenderSettings | null } {
  const errors: SettingsErrors = { fees: {} }
  if (!form.method) errors.method = MESSAGES.method
  errors.rate = percentError(form.rate, RATE_BP_MAX, 'Enter the monthly rate.', MESSAGES.rate)
  errors.penalty = percentError(form.penalty, PENALTY_BP_MAX, 'Enter the penalty, or 0 for none.', MESSAGES.penalty)
  errors.grace = graceError(form.grace)
  const fees = checkFees(form.fees)
  errors.list = fees.list
  errors.fees = fees.fees

  const { method } = form
  const wrong =
    errors.rate || errors.penalty || errors.grace || errors.list || Object.keys(errors.fees).length
  if (!method || wrong) return { errors, request: null }
  return {
    errors,
    request: {
      method,
      rateBp: readHundredths(form.rate)!,
      penaltyBp: readHundredths(form.penalty)!,
      graceDays: Number(form.grace.trim()),
      fees: feesFrom(form.fees),
    },
  }
}

/** A refused save: the field it is about, or the message to show above the form. */
export function settingsFailure(failure: ApiFailure, rows: FeeRow[]): { errors: SettingsErrors; message: string } {
  const { code, message } = failure
  const at = (errors: Partial<SettingsErrors>) => ({ errors: { fees: {}, ...errors }, message: '' })
  if (code === 'invalid_method') return at({ method: MESSAGES.method })
  if (code === 'invalid_rate') return at({ rate: MESSAGES.rate })
  if (code === 'invalid_penalty') return at({ penalty: MESSAGES.penalty })
  if (code === 'invalid_grace_days') return at({ grace: MESSAGES.grace })
  const fees = feeFailure(failure, rows)
  return fees ? at(fees) : { errors: { fees: {} }, message }
}
