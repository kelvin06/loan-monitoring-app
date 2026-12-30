// Every call to the Worker goes through here.
import type { ApiErrorBody, HealthResponse } from '../shared/api'

export type ApiResult<T> = { ok: true; data: T } | { ok: false; message: string }

export const NO_ANSWER = 'Could not reach the server. Check that it is running, then try again.'
export const TIMED_OUT = 'The server did not answer in time. Check that it is running, then try again.'
export const UNEXPECTED = 'The server sent an answer the app did not expect.'

const TIMEOUT_MS = 10_000

function isErrorBody(body: unknown): body is ApiErrorBody {
  const error = (body as Partial<ApiErrorBody> | null)?.error
  return typeof error?.code === 'string' && typeof error.message === 'string'
}

/** `isData` says whether a successful answer has the shape the contract promises. */
async function get<T>(path: string, isData: (body: unknown) => body is T): Promise<ApiResult<T>> {
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  let response: Response
  let body: unknown

  try {
    response = await fetch(path, { headers: { Accept: 'application/json' }, cache: 'no-store', signal })
  } catch {
    return { ok: false, message: signal.aborted ? TIMED_OUT : NO_ANSWER }
  }

  try {
    body = await response.json()
  } catch {
    return { ok: false, message: signal.aborted ? TIMED_OUT : UNEXPECTED }
  }

  if (response.ok && isData(body)) return { ok: true, data: body }
  if (!response.ok && isErrorBody(body)) return { ok: false, message: body.error.message }
  return { ok: false, message: UNEXPECTED }
}

function isHealth(body: unknown): body is HealthResponse {
  const health = body as Partial<HealthResponse> | null
  return health?.ok === true && health.db === true
}

export function getHealth(): Promise<ApiResult<HealthResponse>> {
  return get('/api/health', isHealth)
}
