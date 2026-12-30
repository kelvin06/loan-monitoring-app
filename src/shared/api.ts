// The contract between the Worker and the web app.
//
// Writes send `Content-Type: application/json` and must come from the app's own origin (the browser
// adds Origin). The session is a cookie the web app never reads; send requests same-origin.
//
//   POST /api/auth/sign-in          SignInRequest          -> AuthResponse
//   POST /api/auth/sign-out         (no body)              -> SignOutResponse (also when signed out)
//   POST /api/auth/change-password  ChangePasswordRequest  -> AuthResponse
//   GET  /api/auth/me                                      -> AuthResponse, or 401 `unauthorized`

export interface HealthResponse {
  ok: true
  db: true
}

export type Role = 'admin' | 'lender' | 'borrower'

export interface SignInRequest {
  /** Borrowers only. Leave out or send '' for a lender or the admin. */
  lenderCode?: string
  email: string
  password: string
}

export interface ChangePasswordRequest {
  currentPassword: string
  /** 10 to 128 characters, counted as code points, not trimmed, and not the current one. */
  newPassword: string
}

/**
 * The signed-in person. While the password is temporary only the role is given, and every operation
 * but change password and sign out answers 403 `password_change_required`.
 */
export type SessionUser =
  | { role: Role; mustChangePassword: true }
  | { role: 'admin'; mustChangePassword: false; email: string }
  | { role: 'lender'; mustChangePassword: false; email: string; lenderName: string; lenderCode: string }
  | { role: 'borrower'; mustChangePassword: false; email: string; name: string; lenderName: string }

export interface AuthResponse {
  user: SessionUser
}

export interface SignOutResponse {
  ok: true
}

export type ApiErrorCode =
  | 'invalid_request' // 400: missing or wrongly typed fields, not JSON
  | 'password_length' // 400: new password
  | 'password_unchanged' // 400: new password is the current one
  | 'wrong_password' // 400: current password, on change
  | 'unauthorized' // 401: no live session
  | 'invalid_credentials' // 401: sign-in; the same for an unknown account
  | 'forbidden_origin' // 403
  | 'password_change_required' // 403
  | 'temp_password_expired' // 403: sign-in, said only after the right password
  | 'lender_suspended' // 403: sign-in, said only after the right password
  | 'not_found' // 404
  | 'method_not_allowed' // 405
  | 'payload_too_large' // 413
  | 'locked' // 429: sign-in and change password
  | 'db_unavailable' // 503
  | 'sign_in_unavailable' // 503: APP_SECRET is missing or too short
  | 'internal_error' // 500

/** Every /api error has this shape. `message` is plain English and carries no internals. */
export interface ApiErrorBody {
  error: {
    code: ApiErrorCode
    message: string
  }
}
