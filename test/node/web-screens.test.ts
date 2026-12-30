// The web app's page access rules and form checks. No browser is needed for either.
import { describe, expect, it } from 'vitest'
import type { SessionUser } from '../../src/shared/api'
import { redirectFor } from '../../src/web/access'
import type { ApiFailure } from '../../src/web/api'
import { manilaDateTime, pesos } from '../../src/web/format'
import { changeErrors, changeFailure, lenderErrors, lenderFailure, signInErrors, signInFailure } from '../../src/web/forms'
import { lenderFigures, putLender, type LenderRow } from '../../src/web/lenderRows'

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
  const failure = (code: ApiFailure['code'], message: string) => ({ ok: false as const, code, message })

  it('keeps the server message and adds the next step', () => {
    const message = 'The sign-in details are wrong.'
    expect(signInFailure(failure('invalid_credentials', message), false)).toBe(`${message} Check them and try again.`)
    expect(signInFailure({ ok: false, message: 'No answer.' }, false)).toBe('No answer.')
  })

  it('says whom to ask when a temporary password has expired', () => {
    const expired = failure('temp_password_expired', 'Expired.')
    expect(signInFailure(expired, true)).toContain('Ask your lender for a new one.')
    expect(signInFailure(expired, false)).toContain('Ask the app administrator for a new one.')
  })

  it('does not promise a full 15 minutes for a lock', () => {
    expect(signInFailure(failure('locked', 'Locked.'), false)).toContain('within 15 minutes')
    expect(changeFailure(failure('locked', 'Locked.'), false).message).toContain('within 15 minutes')
  })
})

describe('changeFailure', () => {
  const failure = (code: ApiFailure['code']) => ({ ok: false as const, code, message: 'From the server.' })

  it('says "temporary" while the password is temporary', () => {
    expect(changeFailure(failure('wrong_password'), true)).toEqual({
      field: 'currentPassword',
      message: 'The temporary password is wrong.',
    })
    expect(changeFailure(failure('password_unchanged'), true)).toEqual({
      field: 'newPassword',
      message: 'The new password must be different from the temporary one.',
    })
  })

  it('keeps the server message otherwise, on the field it is about', () => {
    expect(changeFailure(failure('wrong_password'), false)).toEqual({ field: 'currentPassword', message: 'From the server.' })
    expect(changeFailure(failure('password_unchanged'), false).field).toBe('newPassword')
    expect(changeFailure(failure('password_length'), true)).toEqual({ field: 'newPassword', message: 'From the server.' })
    expect(changeFailure(failure('internal_error'), true)).toEqual({ message: 'From the server.' })
  })
})

describe('lenderErrors', () => {
  const good = { name: 'Demo Lending', email: 'a@example.com' }

  it('passes a name and email, spaces around them aside', () => {
    expect(lenderErrors(good)).toEqual({})
    expect(lenderErrors({ name: '  A  ', email: ' a@localhost ' })).toEqual({})
  })

  it('counts the trimmed name in code points, 1 to 100', () => {
    expect(lenderErrors({ ...good, name: ` ${'\u{1F511}'.repeat(100)} ` })).toEqual({})
    expect(lenderErrors({ ...good, name: 'a'.repeat(101) }).name).toContain('100 characters')
    expect(lenderErrors({ ...good, name: '   ' }).name).toContain('Enter')
  })

  it('refuses control characters and half characters in a name', () => {
    expect(lenderErrors({ ...good, name: 'A\tB' }).name).toBeDefined()
    expect(lenderErrors({ ...good, name: 'A\ud800' }).name).toBeDefined()
  })

  it.each(['', 'ana', 'a b@example.com', 'ana@', 'añ@example.com', `${'a'.repeat(250)}@b.co`])(
    'refuses the email "%s"',
    (email) => expect(lenderErrors({ ...good, email }).email).toBeDefined(),
  )
})

describe('lenderFailure', () => {
  const failure = (code: ApiFailure['code']) => ({ ok: false as const, code, message: 'From the server.' })

  it('puts a refusal on the field it is about', () => {
    expect(lenderFailure(failure('invalid_name')).field).toBe('name')
    expect(lenderFailure(failure('invalid_email')).field).toBe('email')
    expect(lenderFailure(failure('email_taken'))).toEqual({
      field: 'email',
      message: 'From the server. Use a different email.',
    })
    expect(lenderFailure(failure('internal_error'))).toEqual({ message: 'From the server.' })
  })
})

describe('pesos', () => {
  it.each([
    [0, '₱0.00'],
    [5, '₱0.05'],
    [100, '₱1.00'],
    [123456, '₱1,234.56'],
    [2383333, '₱23,833.33'],
    [100000000, '₱1,000,000.00'],
    [Number.MAX_SAFE_INTEGER, '₱90,071,992,547,409.91'],
  ])('shows %i centavos as %s', (centavos, text) => expect(pesos(centavos)).toBe(text))
})

describe('lender rows', () => {
  const lender = { id: 1, code: 'DEMA23', name: 'Demo', email: 'a@example.com', status: 'active', borrowerCount: 3 } as const
  const totals = { activeLoans: 3, principalOutstandingCentavos: 2383333, overdueCentavos: 424517 }

  it('keeps the totals of a row when a write answers without them', () => {
    const rows: LenderRow[] = [{ ...lender, totals }, { ...lender, id: 2, totals: null }]

    putLender(rows, { ...lender, status: 'suspended' })
    putLender(rows, { ...lender, id: 2, name: 'Renamed' })

    expect(rows).toEqual([
      { ...lender, status: 'suspended', totals },
      { ...lender, id: 2, name: 'Renamed', totals: null },
    ])
  })

  it('adds a new lender with no totals, which shows as neither zero nor unavailable', () => {
    const rows: LenderRow[] = []

    putLender(rows, lender)

    expect(rows).toEqual([lender])
    expect(lenderFigures(rows[0].totals).map((figure) => [figure.text, figure.state])).toEqual([
      ['–', 'missing'],
      ['–', 'missing'],
      ['–', 'missing'],
    ])
  })

  it('shows the three totals in column order', () => {
    expect(lenderFigures(totals).map((figure) => [figure.label, figure.text])).toEqual([
      ['Active loans', '3'],
      ['Principal outstanding', '₱23,833.33'],
      ['Overdue amount', '₱4,245.17'],
    ])
  })

  it('says unavailable, not zero, for loans that cannot be calculated', () => {
    expect(lenderFigures(null).map((figure) => figure.text)).toEqual(['Unavailable', 'Unavailable', 'Unavailable'])
  })
})

describe('manilaDateTime', () => {
  it('shows Unix seconds as Manila date and time, 8 hours ahead of UTC', () => {
    expect(manilaDateTime(Date.UTC(2026, 11, 31, 16, 5) / 1000)).toBe('1 Jan 2027, 00:05')
    expect(manilaDateTime(Date.UTC(2026, 8, 9, 6, 0) / 1000)).toBe('9 Sep 2026, 14:00')
  })
})
