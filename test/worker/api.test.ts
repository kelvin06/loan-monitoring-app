import { applyD1Migrations, env, reset, SELF } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../../src/worker/app'

const origin = 'http://app.test'
const notFound = { error: { code: 'not_found', message: 'Not found.' } }

beforeEach(async () => {
  await reset()
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
  // The error paths log on purpose; keep the test output readable.
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('GET /api/health', () => {
  it('answers ok when the D1 binding answers', async () => {
    const res = await SELF.fetch(`${origin}/api/health`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('application/json')
    expect(await res.text()).toBe('{"ok":true,"db":true}')
  })

  it('answers 503 without internals when the migration has not run', async () => {
    await reset()
    const res = await SELF.fetch(`${origin}/api/health`)
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({
      error: { code: 'db_unavailable', message: 'The database is not available.' },
    })
  })

  it('answers 503 without internals when the binding throws', async () => {
    const DB = {
      prepare() {
        throw new Error('D1_ERROR: SELECT secret FROM C:\\somewhere')
      },
    } as unknown as D1Database
    const res = await createApp().request('/api/health', {}, { DB })
    expect(res.status).toBe(503)
    const body = await res.text()
    expect(body).toContain('db_unavailable')
    expect(body).not.toMatch(/SELECT|D1_ERROR|somewhere|"ok"/)
  })

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('refuses %s with the error shape', async (method) => {
    const res = await SELF.fetch(`${origin}/api/health`, { method })
    expect(res.status).toBe(405)
    expect(res.headers.get('allow')).toBe('GET, HEAD')
    expect(await res.json()).toEqual({ error: { code: 'method_not_allowed', message: 'Method not allowed.' } })
  })
})

describe('unknown API paths', () => {
  it.each(['/api', '/api/', '/api/nope', '/api/health/', '/api/health/x'])('%s is a JSON 404', async (path) => {
    const res = await SELF.fetch(`${origin}${path}`, { headers: { 'Sec-Fetch-Mode': 'navigate' } })
    expect(res.status).toBe(404)
    expect(res.headers.get('content-type')).toContain('application/json')
    expect(await res.json()).toEqual(notFound)
  })
})

describe('unhandled errors', () => {
  it.each([
    ['an Error', new Error('table lenders at C:\\secret')],
    ['a non-Error value', 'table lenders at C:\\secret'],
  ])('%s becomes a JSON 500 without internals', async (_label, thrown) => {
    const app = createApp()
    app.get('/api/boom', () => {
      throw thrown
    })
    const res = await app.request('/api/boom', {}, env)
    expect(res.status).toBe(500)
    expect(await res.text()).toBe('{"error":{"code":"internal_error","message":"Something went wrong."}}')
  })
})
