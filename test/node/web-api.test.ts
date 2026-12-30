// The web app's API client: what it sends, and what it makes of each kind of answer.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  changePassword,
  createBorrower,
  createLender,
  getBorrower,
  getLenders,
  getLenderSelf,
  getMe,
  getSettings,
  NO_ANSWER,
  resetBorrowerPassword,
  resetLenderPassword,
  saveSettings,
  searchBorrowers,
  setLenderStatus,
  signIn,
  signOut,
  TIMED_OUT,
  UNEXPECTED,
  updateBorrower,
  updateLender,
} from '../../src/web/api'

function answer(status: number, body: string) {
  const fetch = vi.fn().mockResolvedValue(new Response(body, { status }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

afterEach(() => vi.unstubAllGlobals())

const lender = { role: 'lender', mustChangePassword: false, email: 'a@example.com', lenderName: 'A', lenderCode: 'DEMA23' }

describe('getMe', () => {
  it('gives the signed-in person', async () => {
    const fetch = answer(200, JSON.stringify({ user: lender }))

    expect(await getMe()).toEqual({ ok: true, data: { user: lender } })
    expect(fetch.mock.calls[0][0]).toBe('/api/auth/me')
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'GET', cache: 'no-store' })
  })

  it('accepts only the role while the password is temporary', async () => {
    const user = { role: 'borrower', mustChangePassword: true }
    answer(200, JSON.stringify({ user }))

    expect(await getMe()).toEqual({ ok: true, data: { user } })
  })

  it.each([
    [401, 'unauthorized', 'Sign in to continue.'],
    [503, 'db_unavailable', 'The database is not available.'],
    [500, 'internal_error', 'Something went wrong.'],
  ])('passes on the code and message of a %i', async (status, code, message) => {
    answer(status, JSON.stringify({ error: { code, message } }))

    expect(await getMe()).toEqual({ ok: false, code, message })
  })

  it.each([
    ['a web page instead of JSON', 200, '<!doctype html>'],
    ['JSON of another shape', 200, '{"ok":true}'],
    ['JSON null', 200, 'null'],
    ['an unknown role', 200, '{"user":{"role":"owner","mustChangePassword":true}}'],
    ['a lender without its code', 200, JSON.stringify({ user: { ...lender, lenderCode: undefined } })],
    ['an error without the error shape', 502, '{"message":"Bad gateway"}'],
    ['a failed status with a healthy body', 500, JSON.stringify({ user: lender })],
    ['an empty body', 503, ''],
  ])('is an error for %s', async (_case, status, body) => {
    answer(status, body)

    expect(await getMe()).toEqual({ ok: false, message: UNEXPECTED })
  })

  it('is an error when the server cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))

    expect(await getMe()).toEqual({ ok: false, message: NO_ANSWER })
  })
})

describe('writes', () => {
  it.each([
    ['signIn', () => signIn({ lenderCode: '', email: 'a@example.com', password: ' pass word ' }), '/api/auth/sign-in',
      { lenderCode: '', email: 'a@example.com', password: ' pass word ' }],
    ['changePassword', () => changePassword({ currentPassword: 'old', newPassword: 'new' }), '/api/auth/change-password',
      { currentPassword: 'old', newPassword: 'new' }],
  ])('%s posts its fields as JSON, unchanged', async (_name, call, path, sent) => {
    const fetch = answer(200, JSON.stringify({ user: lender }))

    expect((await call()).ok).toBe(true)
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe(path)
    expect(init.method).toBe('POST')
    expect(init.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(init.body)).toEqual(sent)
  })

  it('signOut posts no body', async () => {
    const fetch = answer(200, '{"ok":true}')

    expect(await signOut()).toEqual({ ok: true, data: { ok: true } })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('/api/auth/sign-out')
    expect(init.method).toBe('POST')
    expect(init.body).toBeUndefined()
    expect(init.headers['Content-Type']).toBeUndefined()
  })
})

describe('when the server is too slow', () => {
  // The 10 seconds are not waited out: the signal arrives already timed out.
  function timedOut() {
    const reason = new DOMException('The operation timed out.', 'TimeoutError')
    return vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort(reason))
  }

  afterEach(() => vi.restoreAllMocks())

  it('says so when no answer comes within 10 seconds', async () => {
    const timeout = timedOut()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('', 'TimeoutError')))

    expect(await getMe()).toEqual({ ok: false, message: TIMED_OUT })
    expect(timeout).toHaveBeenCalledWith(10_000)
  })

  it('says so when the answer stops partway', async () => {
    timedOut()
    answer(200, '{"user":')

    expect(await getMe()).toEqual({ ok: false, message: TIMED_OUT })
  })
})

describe('lenders', () => {
  const row = { id: 3, code: 'DEMA23', name: 'Demo', email: 'a@example.com', status: 'active', borrowerCount: 0 }
  const issued = { lender: row, temporaryPassword: 'abcd-efgh-jkmn-pqrs', temporaryPasswordExpiresAt: 1 }
  const values = { name: 'Demo', email: 'a@example.com' }
  const totals = { activeLoans: 1, principalOutstandingCentavos: 2033300, overdueCentavos: 0 }
  const listed = { ...row, totals }

  it('accepts a list with totals, or null for a lender that cannot be calculated', async () => {
    const body = { asOf: '2026-12-30', lenders: [listed, { ...row, id: 4, totals: null }] }
    answer(200, JSON.stringify(body))

    expect(await getLenders()).toEqual({ ok: true, data: body })
  })

  it.each([
    ['no totals field', row],
    ['totals without a figure', { ...row, totals: { activeLoans: 1, principalOutstandingCentavos: 0 } }],
    ['a figure as text', { ...row, totals: { ...totals, overdueCentavos: '0' } }],
    ['a fraction of a centavo', { ...row, totals: { ...totals, overdueCentavos: 0.5 } }],
    ['a negative figure', { ...row, totals: { ...totals, principalOutstandingCentavos: -1 } }],
  ])('is an error for a list row with %s', async (_case, broken) => {
    answer(200, JSON.stringify({ asOf: '2026-12-30', lenders: [listed, broken] }))

    expect(await getLenders()).toEqual({ ok: false, message: UNEXPECTED })
  })

  it.each([
    ['createLender', () => createLender({ ...values, requestKey: 'key-12345' }), '/api/lenders',
      { ...values, requestKey: 'key-12345' }, { ...issued, alreadyCreated: false }],
    ['updateLender', () => updateLender(3, values), '/api/lenders/3/update', values, { lender: row }],
    ['suspend', () => setLenderStatus(3, 'suspend'), '/api/lenders/3/suspend', undefined, { lender: row }],
    ['reactivate', () => setLenderStatus(3, 'reactivate'), '/api/lenders/3/reactivate', undefined, { lender: row }],
    ['resetLenderPassword', () => resetLenderPassword(3), '/api/lenders/3/reset-password', undefined, issued],
  ])('%s posts to its route', async (_name, call, path, sent, body) => {
    const fetch = answer(200, JSON.stringify(body))

    expect(await call()).toEqual({ ok: true, data: body })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe(path)
    expect(init.method).toBe('POST')
    expect(init.body && JSON.parse(init.body)).toEqual(sent)
  })

  it('accepts a repeated create without a password', async () => {
    answer(200, JSON.stringify({ lender: row, alreadyCreated: true }))

    expect((await createLender({ ...values, requestKey: 'key-12345' })).ok).toBe(true)
  })

  it.each([
    ['a create without its password', () => createLender({ ...values, requestKey: 'k' }), { lender: row, alreadyCreated: false }],
    ['a reset without its password', () => resetLenderPassword(3), { lender: row }],
    ['a list with a broken row', () => getLenders(), { asOf: '2026-12-30', lenders: [listed, { ...listed, borrowerCount: undefined }] }],
    ['a list without its day', () => getLenders(), { lenders: [listed] }],
    ['a lender without a reset time', () => getLenderSelf(), { lender: { name: 'Demo', code: 'DEMA23' } }],
  ])('is an error for %s', async (_case, call, body) => {
    answer(200, JSON.stringify(body))

    expect(await call()).toEqual({ ok: false, message: UNEXPECTED })
  })
})

describe('borrowers', () => {
  const borrower = { id: 7, name: 'Ana', email: 'ana@example.com', mobile: '0900 000 0000', address: null }
  const row = { id: 7, name: 'Ana', email: 'ana@example.com', mobile: '0900 000 0000', loanCount: 2, totalOwedCentavos: 100 }
  const list = { asOf: '2026-12-30', borrowers: [row, { ...row, id: 8, totalOwedCentavos: null }], total: 2, page: 1, pageSize: 50 }
  const loan = {
    id: 1,
    releaseDate: '2026-01-10',
    principalCentavos: 500000,
    figures: { status: 'active', totalOwedCentavos: 100, overdueCentavos: 0 },
  }
  const detail = { asOf: '2026-12-30', borrower, totalOwedCentavos: null, loans: [loan, { ...loan, id: 2, figures: null }] }
  const issued = { borrower, temporaryPassword: 'abcd-efgh-jkmn-pqrs', temporaryPasswordExpiresAt: 1 }
  const values = { name: 'Ana', email: 'ana@example.com', mobile: '0900 000 0000', address: '' }

  it.each([
    ['searchBorrowers', () => searchBorrowers({ search: 'ana@example.com', page: 2 }), '/api/borrowers/search',
      { search: 'ana@example.com', page: 2 }, list],
    ['createBorrower', () => createBorrower({ ...values, requestKey: 'key-12345' }), '/api/borrowers',
      { ...values, requestKey: 'key-12345' }, { ...issued, alreadyCreated: false }],
    ['updateBorrower', () => updateBorrower(7, values), '/api/borrowers/7/update', values, { borrower }],
    ['resetBorrowerPassword', () => resetBorrowerPassword(7), '/api/borrowers/7/reset-password', undefined, issued],
  ])('%s posts to its route, with nothing about a person in the address', async (_name, call, path, sent, body) => {
    const fetch = answer(200, JSON.stringify(body))

    expect(await call()).toEqual({ ok: true, data: body })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe(path)
    expect(init.method).toBe('POST')
    expect(init.body && JSON.parse(init.body)).toEqual(sent)
  })

  it('reads one borrower, with a total or loan that cannot be calculated', async () => {
    const fetch = answer(200, JSON.stringify(detail))

    expect(await getBorrower(7)).toEqual({ ok: true, data: detail })
    expect(fetch.mock.calls[0][0]).toBe('/api/borrowers/7')
    expect(fetch.mock.calls[0][1].method).toBe('GET')
  })

  it.each([
    ['a list row without its total', () => searchBorrowers({}), { ...list, borrowers: [{ ...row, totalOwedCentavos: undefined }] }],
    ['a list without its count', () => searchBorrowers({}), { ...list, total: undefined }],
    ['a list without its day', () => searchBorrowers({}), { ...list, asOf: undefined }],
    ['a borrower without the day of its figures', () => getBorrower(7), { ...detail, asOf: undefined }],
    ['a page size of zero', () => searchBorrowers({}), { ...list, pageSize: 0 }],
    ['a loan of an unknown status', () => getBorrower(7), { ...detail, loans: [{ ...loan, figures: { ...loan.figures, status: 'lost' } }] }],
    ['a loan without figures', () => getBorrower(7), { ...detail, loans: [{ ...loan, figures: undefined }] }],
    ['a release date that is not one', () => getBorrower(7), { ...detail, loans: [{ ...loan, releaseDate: 'soon' }] }],
    ['a borrower without an address field', () => getBorrower(7), { ...detail, borrower: { ...borrower, address: undefined } }],
    ['a create without its password', () => createBorrower({ ...values, requestKey: 'k' }), { borrower, alreadyCreated: false }],
    ['a reset without its password', () => resetBorrowerPassword(7), { borrower }],
  ])('is an error for %s', async (_case, call, body) => {
    answer(200, JSON.stringify(body))

    expect(await call()).toEqual({ ok: false, message: UNEXPECTED })
  })

  it('accepts a repeated create without a password', async () => {
    answer(200, JSON.stringify({ borrower, alreadyCreated: true }))

    expect((await createBorrower({ ...values, requestKey: 'key-12345' })).ok).toBe(true)
  })
})

describe('settings', () => {
  const settings = {
    method: 'flat' as const,
    rateBp: 200,
    penaltyBp: 500,
    graceDays: 3,
    fees: [
      { name: 'Processing fee', kind: 'percent' as const, percentBp: 250 },
      { name: 'Document fee', kind: 'fixed' as const, amountCentavos: 15000 },
    ],
  }

  it('reads what is stored, or that nothing is', async () => {
    const fetch = answer(200, JSON.stringify({ settings }))
    expect(await getSettings()).toEqual({ ok: true, data: { settings } })
    expect(fetch.mock.calls[0][0]).toBe('/api/settings')
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'GET' })

    answer(200, '{"settings":null}')
    expect(await getSettings()).toEqual({ ok: true, data: { settings: null } })
  })

  it('posts all of it, and does not take "nothing saved" as the answer', async () => {
    const fetch = answer(200, JSON.stringify({ settings }))
    expect(await saveSettings(settings)).toEqual({ ok: true, data: { settings } })
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'POST', body: JSON.stringify(settings) })

    answer(200, '{"settings":null}')
    expect(await saveSettings(settings)).toEqual({ ok: false, message: UNEXPECTED })
  })

  it.each([
    ['no settings field', {}],
    ['another method', { settings: { ...settings, method: 'other' } }],
    ['a rate with a fraction', { settings: { ...settings, rateBp: 2.5 } }],
    ['no fee list', { settings: { ...settings, fees: undefined } }],
    ['a fee without its value', { settings: { ...settings, fees: [{ name: 'A', kind: 'fixed', percentBp: 1 }] } }],
  ])('is an error for %s', async (_case, body) => {
    answer(200, JSON.stringify(body))
    expect(await getSettings()).toEqual({ ok: false, message: UNEXPECTED })
  })
})
