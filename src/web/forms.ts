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
