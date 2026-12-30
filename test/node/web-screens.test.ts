// The web app's page access rules and form checks. No browser is needed for either.
import { describe, expect, it } from 'vitest'
import type { SessionUser } from '../../src/shared/api'
import { redirectFor } from '../../src/web/access'
import { changeErrors, signInErrors, signInFailure } from '../../src/web/forms'

const temporary: SessionUser = { role: 'borrower', mustChangePassword: true }
const admin: SessionUser = { role: 'admin', mustChangePassword: false, email: 'a@example.com' }

describe('redirectFor', () => {
  it('sends a signed-out visitor to sign-in', () => {
    for (const route of ['root', 'admin', 'lender', 'borrower', 'change-password']) {
      expect(redirectFor(route, null)).toBe('sign-in')
    }
    expect(redirectFor('sign-in', null)).toBeNull()
    expect(redirectFor('not-found', null)).toBeNull()
  })

  it('keeps a temporary password on the change page', () => {
    for (const route of ['root', 'sign-in', 'borrower', 'admin', 'not-found']) {
      expect(redirectFor(route, temporary)).toBe('change-password')
    }
    expect(redirectFor('change-password', temporary)).toBeNull()
  })

  it('sends a signed-in person from the start and sign-in pages to their home', () => {
    expect(redirectFor('root', admin)).toBe('admin')
    expect(redirectFor('sign-in', admin)).toBe('admin')
    expect(redirectFor('change-password', admin)).toBeNull()
  })
})

describe('signInErrors', () => {
  const good = { lenderCode: '', email: 'a@example.com', password: 'x' }

  it('passes filled fields, with or without a lender code', () => {
    expect(signInErrors(good)).toEqual({})
    expect(signInErrors({ ...good, lenderCode: 'zz', email: ' a@localhost ' })).toEqual({})
  })

  it('asks for what is missing or wrong', () => {
    expect(signInErrors({ lenderCode: '', email: '  ', password: '' })).toEqual({
      email: 'Enter an email address.',
      password: 'Enter a password.',
    })
    expect(signInErrors({ ...good, email: 'ana' }).email).toContain('valid email')
  })
})

describe('changeErrors', () => {
  const fields = (newPassword: string, repeatPassword = newPassword) => ({
    currentPassword: 'current',
    newPassword,
    repeatPassword,
  })

  it('counts code points, 10 to 128, and does not trim', () => {
    expect(changeErrors(fields('a'.repeat(9)), false).newPassword).toBeDefined()
    expect(changeErrors(fields('\u{1F511}'.repeat(9)), false).newPassword).toBeDefined()
    expect(changeErrors(fields('a'.repeat(129)), false).newPassword).toBeDefined()
    expect(changeErrors(fields(' '.repeat(10)), false)).toEqual({})
    expect(changeErrors(fields('\u{1F511}'.repeat(128)), false)).toEqual({})
  })

  it('asks for the two new passwords to match', () => {
    expect(changeErrors(fields('a'.repeat(10), 'b'.repeat(10)), false)).toEqual({
      repeatPassword: 'The two new passwords do not match.',
    })
  })

  it('names the password it wants', () => {
    const empty = { currentPassword: '', newPassword: '', repeatPassword: '' }
    expect(changeErrors(empty, true).currentPassword).toBe('Enter your temporary password.')
    expect(changeErrors(empty, false).currentPassword).toBe('Enter your current password.')
  })
})

describe('signInFailure', () => {
  it('keeps the server message and adds the next step', () => {
    const message = 'The sign-in details are wrong.'
    expect(signInFailure({ ok: false, code: 'invalid_credentials', message })).toBe(`${message} Check them and try again.`)
    expect(signInFailure({ ok: false, code: 'locked', message: 'Locked.' })).toBe('Locked.')
    expect(signInFailure({ ok: false, message: 'No answer.' })).toBe('No answer.')
  })
})
