// The contract between the Worker and the web app.

export interface HealthResponse {
  ok: true
  db: true
}

export type ApiErrorCode = 'not_found' | 'method_not_allowed' | 'db_unavailable' | 'internal_error'

/** Every /api error has this shape. `message` is plain English and carries no internals. */
export interface ApiErrorBody {
  error: {
    code: ApiErrorCode
    message: string
  }
}
