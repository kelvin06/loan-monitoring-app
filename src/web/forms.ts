// Checks made before a request is sent, and the wording around the Worker's refusals. The Worker
// checks everything again.
import type { ApiFailure } from './api'

// The contract's limits (src/shared/api.ts), counted in code points as the Worker counts them.
const PASSWORD_MIN = 10
const PASSWORD_MAX = 128

export type Errors<Field extends string> = Partial<Record<Field, string>>

export interface SignInFields {
  lenderCode: string
  email: string
  password: string
}

/** The lender code is left to the Worker: a wrong one must answer like any other wrong detail. */
export function signInErrors({ email, password }: SignInFields): Errors<keyof SignInFields> {
  const errors: Errors<keyof SignInFields> = {}
  if (!email.trim()) errors.email = 'Enter an email address.'
  else if (!/^[^\s@]+@[^\s@]+$/.test(email.trim())) {
    errors.email = 'Enter a valid email address, such as name@example.com.'
  }
  if (!password) errors.password = 'Enter a password.'
  return errors
}

export interface ChangeFields {
  currentPassword: string
  newPassword: string
  repeatPassword: string
}

/** Passwords are never trimmed: a space is part of a password. */
export function changeErrors(fields: ChangeFields, temporary: boolean): Errors<keyof ChangeFields> {
  const { currentPassword, newPassword, repeatPassword } = fields
  const errors: Errors<keyof ChangeFields> = {}
  if (!currentPassword) {
    errors.currentPassword = temporary ? 'Enter your temporary password.' : 'Enter your current password.'
  }
  const length = [...newPassword].length
  if (!newPassword) errors.newPassword = 'Enter a new password.'
  else if (length < PASSWORD_MIN || length > PASSWORD_MAX) errors.newPassword = 'Use a password of 10 to 128 characters.'
  if (!repeatPassword) errors.repeatPassword = 'Enter the new password again.'
  else if (repeatPassword !== newPassword) errors.repeatPassword = 'The two new passwords do not match.'
  return errors
}

// The lock lasts 15 minutes from the last counted try, so what is left of it may be much less.
const LOCKED = 'Too many failed attempts. Try again later, within 15 minutes.'

/**
 * The Worker's message, with what to do next where its message does not say. A sign-in with a lender
 * code is a borrower's.
 */
export function signInFailure({ code, message }: ApiFailure, borrower: boolean): string {
  if (code === 'invalid_credentials') return `${message} Check them and try again.`
  if (code === 'lender_suspended') return `${message} Contact the app administrator to have it reactivated.`
  if (code === 'temp_password_expired') {
    const whom = borrower ? 'your lender' : 'the app administrator'
    return `Your temporary password has expired. Ask ${whom} for a new one.`
  }
  if (code === 'locked') return LOCKED
  return message
}

/** A refused password change: what to say, and the field it is about if it is about one. */
export function changeFailure(
  { code, message }: ApiFailure,
  temporary: boolean,
): { field?: keyof ChangeFields; message: string } {
  if (code === 'wrong_password') {
    return { field: 'currentPassword', message: temporary ? 'The temporary password is wrong.' : message }
  }
  if (code === 'password_unchanged') {
    const unchanged = 'The new password must be different from the temporary one.'
    return { field: 'newPassword', message: temporary ? unchanged : message }
  }
  if (code === 'password_length') return { field: 'newPassword', message }
  return { message: code === 'locked' ? LOCKED : message }
}

// The Worker's limits for a lender (src/shared/api.ts).
const NAME_MAX = 100
const EMAIL_MAX = 254

export interface LenderFields {
  name: string
  email: string
}

/** The one name rule, for lenders and borrowers. `missing` is what to say when there is none. */
function nameError(typed: string, missing: string): string | undefined {
  const name = typed.trim()
  if (!name) return missing
  if ([...name].length > NAME_MAX) return 'Use a name of 100 characters or fewer.'
  if (/[\p{Cc}\p{Cs}]/u.test(name)) return 'Remove the tab or other hidden characters from the name.'
}

function emailError(typed: string): string | undefined {
  const email = typed.trim()
  if (!email) return 'Enter an email address.'
  if (email.length > EMAIL_MAX || !/^[!-~]+@[!-~]+$/.test(email)) {
    return 'Enter an email address like name@example.com, in plain letters and numbers, without spaces.'
  }
}

/** Only the fields that have something wrong with them. */
function only<Field extends string>(checked: Record<Field, string | undefined>): Errors<Field> {
  return Object.fromEntries(Object.entries(checked).filter(([, error]) => error)) as Errors<Field>
}

/** Whether the lender form holds something that closing it would lose. Adding starts from empty fields. */
export function lenderChanged(form: LenderFields, stored: LenderFields = { name: '', email: '' }): boolean {
  return form.name.trim() !== stored.name || form.email.trim() !== stored.email
}

/** Both are trimmed, as the Worker trims them. The name is counted in code points. */
export function lenderErrors({ name, email }: LenderFields): Errors<keyof LenderFields> {
  return only({ name: nameError(name, 'Enter the lender’s name.'), email: emailError(email) })
}

/** A refused add or edit: what to say, and the field it is about if it is about one. */
export function lenderFailure({ code, message }: ApiFailure): { field?: keyof LenderFields; message: string } {
  if (code === 'invalid_name') return { field: 'name', message }
  if (code === 'invalid_email') return { field: 'email', message }
  if (code === 'email_taken') return { field: 'email', message: `${message} Use a different email.` }
  return { message }
}

// The Worker's limits for a borrower (src/shared/api.ts).
const ADDRESS_MAX = 200
export const SEARCH_MAX = EMAIL_MAX

export interface BorrowerFields {
  name: string
  email: string
  mobile: string
  address: string
}

function mobileError(typed: string): string | undefined {
  const mobile = typed.trim()
  if (!mobile) return 'Enter a mobile number.'
  if (!/^[0-9 +-]+$/.test(mobile)) return 'Use only digits, spaces, + and - in the mobile number.'
  if (mobile.replace(/[^0-9]/g, '').length < 7) return 'Enter a mobile number with at least 7 digits.'
  if (mobile.length > 20) return 'Use a mobile number of 20 characters or fewer.'
}

/** Optional. Line and paragraph breaks and control characters would make it more than one line. */
function addressError(typed: string): string | undefined {
  const address = typed.trim()
  if ([...address].length > ADDRESS_MAX) return 'Use an address of 200 characters or fewer.'
  if (/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(address)) return 'Remove the tab or other hidden characters from the address.'
}

/** Whether the borrower form holds something that leaving it would lose. Adding starts from empty fields. */
export function borrowerChanged(
  form: BorrowerFields,
  stored: Omit<BorrowerFields, 'address'> & { address: string | null } = { name: '', email: '', mobile: '', address: '' },
): boolean {
  return (
    form.name.trim() !== stored.name ||
    form.email.trim() !== stored.email ||
    form.mobile.trim() !== stored.mobile ||
    form.address.trim() !== (stored.address ?? '')
  )
}

/** All are trimmed, as the Worker trims them. */
export function borrowerErrors({ name, email, mobile, address }: BorrowerFields): Errors<keyof BorrowerFields> {
  return only({
    name: nameError(name, 'Enter the borrower’s full name.'),
    email: emailError(email),
    mobile: mobileError(mobile),
    address: addressError(address),
  })
}

/** A refused add or edit: what to say, and the field it is about if it is about one. */
export function borrowerFailure({ code, message }: ApiFailure): { field?: keyof BorrowerFields; message: string } {
  if (code === 'invalid_name') return { field: 'name', message }
  if (code === 'invalid_email') return { field: 'email', message }
  if (code === 'invalid_mobile') return { field: 'mobile', message }
  if (code === 'invalid_address') return { field: 'address', message }
  if (code === 'email_taken') return { field: 'email', message: `${message} Use a different email.` }
  return { message }
}
