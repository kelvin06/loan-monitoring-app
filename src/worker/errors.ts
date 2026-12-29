import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { ApiErrorBody, ApiErrorCode } from '../shared/api'

const errors: Record<ApiErrorCode, { status: ContentfulStatusCode; message: string }> = {
  not_found: { status: 404, message: 'Not found.' },
  method_not_allowed: { status: 405, message: 'Method not allowed.' },
  db_unavailable: { status: 503, message: 'The database is not available.' },
  internal_error: { status: 500, message: 'Something went wrong.' },
}

export function apiError(c: Context, code: ApiErrorCode): Response {
  const { status, message } = errors[code]
  return c.json<ApiErrorBody>({ error: { code, message } }, status)
}
