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
//
// Lender only (same refusals). The lender is always the signed-in one.
//   POST /api/borrowers/search              SearchBorrowersRequest -> BorrowerListResponse
//   POST /api/borrowers                     CreateBorrowerRequest  -> CreateBorrowerResponse
//   GET  /api/borrowers/:id                                        -> BorrowerDetailResponse
//   POST /api/borrowers/:id/update          UpdateBorrowerRequest  -> BorrowerResponse
//   POST /api/borrowers/:id/reset-password  (no body)              -> ResetBorrowerPasswordResponse
// An `:id` that is not one of the lender's borrowers answers 404 `not_found`, whatever the body.
// Search is a POST so that no name or email is ever in a URL.
//
// Lender only (same refusals). The lender is always the signed-in one.
//   GET  /api/settings                                             -> SettingsResponse
//   POST /api/settings                      SaveSettingsRequest    -> SaveSettingsResponse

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

export interface SearchBorrowersRequest {
  /**
   * Part of a name or email, taken literally, ignoring the case of ASCII letters only; at most 254
   * characters after trimming. Leave out or send '' for everyone.
   */
  search?: string
  /** A whole number from 1; 1 if left out. A page past the end is empty. */
  page?: number
}

export interface Borrower {
  id: number
  name: string
  /** The login email. */
  email: string
  mobile: string
  address: string | null
}

export interface BorrowerListItem {
  id: number
  name: string
  email: string
  mobile: string
  /** Every loan, whatever its status. */
  loanCount: number
  /**
   * Total owed on the active loans as of today in Manila, interest not yet due and penalties
   * included. null when one of this borrower's loans cannot be calculated.
   */
  totalOwedCentavos: number | null
}

/** Ordered by name, ignoring case, then by id. */
export interface BorrowerListResponse {
  borrowers: BorrowerListItem[]
  /** Borrowers matching the search, on all pages. */
  total: number
  page: number
  /** 50. */
  pageSize: number
}

export type LoanStatus = 'active' | 'fully_paid' | 'cancelled'

export interface BorrowerLoan {
  id: number
  /** YYYY-MM-DD */
  releaseDate: string
  principalCentavos: number
  /** Worked out as of today in Manila; null when this loan cannot be calculated. */
  figures: { status: LoanStatus; totalOwedCentavos: number; overdueCentavos: number } | null
}

export interface BorrowerDetailResponse {
  borrower: Borrower
  /** As in the list. */
  totalOwedCentavos: number | null
  /** Latest release first. */
  loans: BorrowerLoan[]
}

export interface BorrowerResponse {
  borrower: Borrower
}

export interface UpdateBorrowerRequest {
  /** The same rule as a lender's name. */
  name: string
  /** ASCII without spaces, at most 254. Changing it (case aside) signs the borrower out. */
  email: string
  /** 7 to 20 characters after trimming: digits, spaces, + and -, at least 7 of them digits. */
  mobile: string
  /** One line, at most 200 characters after trimming, no control or bidi characters. '' (or nothing visible) for none. */
  address: string
}

export interface CreateBorrowerRequest extends Omit<UpdateBorrowerRequest, 'address'> {
  /** May be left out. */
  address?: string
  /** As for CreateLenderRequest. */
  requestKey: string
}

/**
 * The lender's code, which the borrower also needs to sign in, is in SessionUser. `alreadyCreated`
 * as for CreateLenderResponse.
 */
export type CreateBorrowerResponse =
  | (BorrowerResponse & TemporaryPassword & { alreadyCreated: false })
  | (BorrowerResponse & { alreadyCreated: true })

export type ResetBorrowerPasswordResponse = BorrowerResponse & TemporaryPassword

export type InterestMethod = 'flat' | 'diminishing'

/** Money is whole centavos, percentages whole basis points. Limits are in shared/settings.ts. */
export type SettingFee =
  | {
      /** 1 to 60 code points after trimming; unique in the list, ignoring case. */
      name: string
      kind: 'fixed'
      /** 1 to 99999999. */
      amountCentavos: number
    }
  | {
      name: string
      kind: 'percent'
      /** Of the principal: 1 to 10000. */
      percentBp: number
    }

/** What a new loan is prefilled with. Saved loans never change with it. */
export interface LenderSettings {
  method: InterestMethod
  /** Monthly: 0 to 2000. */
  rateBp: number
  /** 0 to 2500. */
  penaltyBp: number
  /** 0 to 30. */
  graceDays: number
  /** At most 10, in the order shown. */
  fees: SettingFee[]
}

/** null until the lender saves for the first time: there are no defaults before that. */
export interface SettingsResponse {
  settings: LenderSettings | null
}

/** All of it every time; it replaces what was saved. A fee carries the value of its kind only. */
export type SaveSettingsRequest = LenderSettings

/** What is now stored, with the names trimmed. */
export interface SaveSettingsResponse {
  settings: LenderSettings
}

export type ApiErrorCode =
  | 'invalid_request' // 400: missing or wrongly typed fields, not JSON
  | 'invalid_method' // 400: settings interest method
  | 'invalid_rate' // 400: settings monthly rate
  | 'invalid_penalty' // 400: settings penalty
  | 'invalid_grace_days' // 400: settings grace days
  | 'too_many_fees' // 400: more than 10 fees
  | 'invalid_fee_name' // 400: a fee name; the message says which fee
  | 'duplicate_fee_name' // 400: two fees with one name; the message says which fee
  | 'invalid_fee_amount' // 400: a fixed fee's amount; the message says which fee
  | 'invalid_fee_percent' // 400: a percent fee's percent; the message says which fee
  | 'invalid_name' // 400: lender or borrower name
  | 'invalid_email' // 400: lender or borrower email
  | 'invalid_mobile' // 400: borrower mobile number
  | 'invalid_address' // 400: borrower address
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
  | 'email_taken' // 409: another login uses it (lender: a lender or the admin; borrower: the same lender's)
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
