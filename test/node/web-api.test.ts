// The web app's API client: what it makes of each kind of answer to GET /api/health.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getHealth, NO_ANSWER, UNEXPECTED } from '../../src/web/api'

function answer(status: number, body: string) {
  const fetch = vi.fn().mockResolvedValue(new Response(body, { status }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

afterEach(() => vi.unstubAllGlobals())

describe('getHealth', () => {
  it('is ok when the server says the database answers', async () => {
    const fetch = answer(200, '{"ok":true,"db":true}')

    expect(await getHealth()).toEqual({ ok: true, data: { ok: true, db: true } })
    expect(fetch.mock.calls[0][0]).toBe('/api/health')
  })

  it.each([
    [503, 'db_unavailable', 'The database is not available.'],
    [500, 'internal_error', 'Something went wrong.'],
  ])('passes on the message of a %i', async (status, code, message) => {
    answer(status, JSON.stringify({ error: { code, message } }))

    expect(await getHealth()).toEqual({ ok: false, message })
  })

  it.each([
    ['a web page instead of JSON', 200, '<!doctype html>'],
    ['JSON of another shape', 200, '{"ok":true}'],
    ['JSON null', 200, 'null'],
    ['an error without the error shape', 502, '{"message":"Bad gateway"}'],
    ['a failed status with a healthy body', 500, '{"ok":true,"db":true}'],
    ['an empty body', 503, ''],
  ])('is an error for %s', async (_case, status, body) => {
    answer(status, body)

    expect(await getHealth()).toEqual({ ok: false, message: UNEXPECTED })
  })

  it('is an error when the server cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))

    expect(await getHealth()).toEqual({ ok: false, message: NO_ANSWER })
  })
})
