// The contract between the Worker and the web app.
//
// Writes send `Content-Type: application/json` and must come from the app's own origin (the browser
// adds Origin). The session is a cookie the web app never reads; send requests same-origin.
//
//   POST /api/auth/sign-in          SignInRequest          -> AuthResponse
//   POST /api/auth/sign-out         (no body)              -> SignOutResponse (also when signed out)
//   POST /api/auth/change-password  ChangePasswordRequest  -> AuthResponse
//   GET  /api/auth/me                                      -> AuthResponse, or 401 `unauthorized`
//
// Admin only. Signed out: 401 `unauthorized`; temporary password: 403 `password_change_required`; any
// other role: 403 `forbidden`, whatever the id or body.
//   GET  /api/lenders                                            -> LenderListResponse
//   POST /api/lenders                       CreateLenderRequest  -> CreateLenderResponse
//   POST /api/lenders/:id/update            UpdateLenderRequest  -> LenderResponse
//   POST /api/lenders/:id/suspend           (no body)            -> LenderResponse
//   POST /api/lenders/:id/reactivate        (no body)            -> LenderResponse
//   POST /api/lenders/:id/reset-password    (no body)            -> ResetLenderPasswordResponse
// An `:id` that is not an existing lender answers 404 `not_found`.
// Only the list carries totals; the other answers are a LenderSummary.
//
// Lender only (same refusals):
//   GET  /api/lender/self                                        -> LenderSelfResponse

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

export type LenderStatus = 'active' | 'suspended'

/** A lender as the admin sees it. Borrowers are only counted. */
export interface LenderSummary {
  id: number
  /** 6 characters, never changes. */
  code: string
  name: string
  email: string
  status: LenderStatus
  borrowerCount: number
}

/** Worked out on request, as of today in Manila. Money is whole centavos. */
export interface LenderTotals {
  /** Loans not cancelled with something still owed. */
  activeLoans: number
  /** Unpaid principal of those loans. */
  principalOutstandingCentavos: number
  /** Unpaid principal, interest and penalties of Overdue instalments. */
  overdueCentavos: number
}

/** A row of the list. `totals` is null when this lender's loans cannot be calculated. */
export interface LenderListItem extends LenderSummary {
  totals: LenderTotals | null
}

/** Ordered by name, ignoring case. */
export interface LenderListResponse {
  lenders: LenderListItem[]
}

export interface LenderResponse {
  lender: LenderSummary
}

export interface UpdateLenderRequest {
  /** 1 to 100 characters (code points) after trimming, at least one visible, no control or bidi characters. */
  name: string
  /** ASCII without spaces, at most 254. Changing it (case aside) signs the lender out. */
  email: string
}

export interface CreateLenderRequest extends UpdateLenderRequest {
  /** One per form, resent on retry: 8 to 64 printable ASCII characters, e.g. crypto.randomUUID(). */
  requestKey: string
}

/** Shown once: no later answer contains it. */
export interface TemporaryPassword {
  temporaryPassword: string
  /** Unix seconds, 7 days from now. */
  temporaryPasswordExpiresAt: number
}

/**
 * `alreadyCreated` means the requestKey was used before: `lender` is what is stored now (not
 * necessarily what was just sent), nothing was written and there is no password. Offer a reset.
 */
export type CreateLenderResponse =
  | (LenderResponse & TemporaryPassword & { alreadyCreated: false })
  | (LenderResponse & { alreadyCreated: true })

export type ResetLenderPasswordResponse = LenderResponse & TemporaryPassword

export interface LenderSelfResponse {
  lender: {
    name: string
    code: string
    status: LenderStatus
    /** Unix seconds of the last time the admin issued a new temporary password; null if never. */
    passwordResetAt: number | null
  }
}

export type ApiErrorCode =
  | 'invalid_request' // 400: missing or wrongly typed fields, not JSON
  | 'invalid_name' // 400: lender name
  | 'invalid_email' // 400: lender email
  | 'password_length' // 400: new password
  | 'password_unchanged' // 400: new password is the current one
  | 'wrong_password' // 400: current password, on change
  | 'unauthorized' // 401: no live session
  | 'invalid_credentials' // 401: sign-in; the same for an unknown account
  | 'forbidden_origin' // 403
  | 'forbidden' // 403: signed in, but not for this role
  | 'password_change_required' // 403
  | 'temp_password_expired' // 403: sign-in, said only after the right password
  | 'lender_suspended' // 403: sign-in, said only after the right password
  | 'not_found' // 404
  | 'method_not_allowed' // 405
  | 'email_taken' // 409: another lender or the admin signs in with it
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
