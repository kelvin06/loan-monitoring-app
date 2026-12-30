import type { Ctx } from './data'

export interface Env {
  DB: D1Database
  /** Password pepper and lockout key, at least 32 characters. Locally from .dev.vars; see README.md. */
  APP_SECRET?: string
}

/** What Hono carries for a request. `ctx` and `tokenHash` exist only behind requireSession. */
export interface AppEnv {
  Bindings: Env
  Variables: {
    /** Unix seconds, read once per request. */
    now: number
    ctx: Ctx
    tokenHash: string
  }
}
