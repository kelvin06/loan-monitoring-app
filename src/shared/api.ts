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
//
// Lender only (same refusals). The lender is always the signed-in one.
//   POST /api/borrowers/:id/loans/preview   LoanTermsRequest       -> LoanPreviewResponse  (writes nothing)
//   POST /api/borrowers/:id/loans           CreateLoanRequest      -> CreateLoanResponse
//   POST /api/loans/search                  SearchLoansRequest     -> LoanListResponse
//   GET  /api/loans/:id                                            -> LoanLedgerResponse
//   POST /api/loans/:id/cancel              CancelLoanRequest      -> LoanLedgerResponse
// A borrower or loan id that is not the lender's own answers 404 `not_found`, whatever the body.
//
// Entries (lender only, same refusals and 404). A preview writes nothing, gives the refusals the write
// would give and returns the `seq` that the write must send back. A write whose `seq` no longer matches
// the loan answers 409 `loan_changed` and writes nothing: preview again.
//   POST /api/loans/:id/payments/preview                  PaymentPreviewRequest  -> PaymentPreviewResponse
//   POST /api/loans/:id/payments                          RecordPaymentRequest   -> LoanLedgerResponse
//   POST /api/loans/:id/entries/:entryId/reverse/preview  UndoPreviewRequest     -> EntryPreviewResponse
//   POST /api/loans/:id/entries/:entryId/reverse          UndoPaymentRequest     -> LoanLedgerResponse
//
// Lender only:
//   GET  /api/lender/due                                                        -> DueListResponse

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
  /** The Manila day the totals are worked out for, YYYY-MM-DD. */
  asOf: string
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
  /** The Manila day the totals are worked out for, YYYY-MM-DD. */
  asOf: string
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
  /** The Manila day the figures are worked out for, YYYY-MM-DD. */
  asOf: string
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

export type ScheduleType = 'monthly' | 'semi_monthly'

/**
 * The terms of a new loan. Money is whole centavos and percentages whole basis points. The amounts of
 * the schedule are never sent: the server computes them.
 */
export interface LoanTermsRequest {
  loanAmountCentavos: number
  downPaymentCentavos: number
  /** Monthly: 0 to 2000. */
  rateBp: number
  /** 1 to 60. */
  termMonths: number
  method: InterestMethod
  scheduleType: ScheduleType
  /** Semi-monthly: two days of the month, in either order. Monthly: null or left out. */
  dueDays?: [number, number] | null
  /** YYYY-MM-DD: today (Manila) or earlier, at most 5 years back. */
  releaseDate: string
  /** YYYY-MM-DD: 1 to 60 days after the release date. */
  firstDueDate: string
  penaltyBp: number
  graceDays: number
  /** As in the settings: at most 10. */
  fees: SettingFee[]
}

export interface LoanFee {
  name: string
  kind: 'fixed' | 'percent'
  /** null for a fixed fee. */
  percentBp: number | null
  /** What the fee comes to on this loan. */
  amountCentavos: number
}

export interface ScheduleRow {
  number: number
  dueDate: string
  principalCentavos: number
  interestCentavos: number
  totalCentavos: number
  /** Principal left in the schedule after this instalment. Payments do not change it. */
  balanceCentavos: number
}

export interface LoanPreviewResponse {
  asOf: string
  borrower: { id: number; name: string }
  preview: {
    principalCentavos: number
    fees: LoanFee[]
    feeTotalCentavos: number
    moneyReleasedCentavos: number
    instalmentCount: number
    totalInterestCentavos: number
    /** Principal plus interest. */
    totalToPayCentavos: number
    /** Smaller day first; null for monthly. */
    dueDays: [number, number] | null
    /** Warn before saving. */
    releaseIsPast: boolean
    instalments: ScheduleRow[]
  }
}

export interface CreateLoanRequest extends LoanTermsRequest {
  /** One per form, resent on retry: 8 to 64 printable ASCII characters. */
  requestKey: string
}

/**
 * `alreadyCreated`: the requestKey made this same loan before, and nothing was written now. The same
 * key with other terms or another borrower answers 409 `request_key_conflict` with `error.loanId`.
 */
export interface CreateLoanResponse {
  loanId: number
  alreadyCreated: boolean
}

/** The oldest instalment with anything unpaid. */
export interface NextDue {
  number: number
  dueDate: string
  /** What is unpaid on it, penalty included. */
  amountCentavos: number
}

export interface SearchLoansRequest {
  /** Part of the borrower's name or email, as for SearchBorrowersRequest. */
  search?: string
  /** Leave out or send '' for every loan. */
  status?: LoanStatus | ''
  page?: number
}

export interface LoanListItem {
  id: number
  borrowerId: number
  borrowerName: string
  releaseDate: string
  principalCentavos: number
  /**
   * null when this loan cannot be calculated; such a loan is listed only when no status is asked for.
   * A cancelled loan owes 0 and has no next due.
   */
  figures: { status: LoanStatus; totalOwedCentavos: number; overdueCentavos: number; nextDue: NextDue | null } | null
}

/** Latest release first, then latest saved. */
export interface LoanListResponse {
  asOf: string
  loans: LoanListItem[]
  /** Loans matching the search and status, on all pages. */
  total: number
  page: number
  /** 50. */
  pageSize: number
}

export type InstalmentStatus = 'paid' | 'overdue' | 'due_today' | 'partial' | 'upcoming'

export interface LedgerInstalment extends ScheduleRow {
  /** null when the loan cannot be calculated. */
  state: {
    /** Penalty charged, paid or not. */
    penaltyCentavos: number
    unpaidPenaltyCentavos: number
    unpaidInterestCentavos: number
    unpaidPrincipalCentavos: number
    unpaidCentavos: number
    /** null on a cancelled loan. */
    status: InstalmentStatus | null
  } | null
}

/** How much of an entry went to one instalment. */
export interface LedgerShare {
  number: number
  penaltyCentavos: number
  interestCentavos: number
  principalCentavos: number
}

export interface LedgerEntry {
  id: number
  type: 'payment' | 'payoff' | 'reversal' | 'cancel'
  date: string
  cashCentavos: number
  discountCentavos: number
  reason: string | null
  /** The entry a reversal undoes; null otherwise. */
  reversesEntryId: number | null
  /** A payment or payoff that a reversal has undone. */
  reversed: boolean
  /** Only on an active payment or payoff of a loan that can be calculated. */
  allocation: { cash: LedgerShare[]; discount: LedgerShare[] } | null
}

export interface LoanLedgerResponse {
  asOf: string
  loan: {
    id: number
    borrower: { id: number; name: string }
    loanAmountCentavos: number
    downPaymentCentavos: number
    principalCentavos: number
    feeTotalCentavos: number
    moneyReleasedCentavos: number
    totalInterestCentavos: number
    rateBp: number
    termMonths: number
    method: InterestMethod
    scheduleType: ScheduleType
    dueDays: [number, number] | null
    releaseDate: string
    firstDueDate: string
    penaltyBp: number
    graceDays: number
    fees: LoanFee[]
  }
  /** null when the loan cannot be calculated: show the terms and schedule with "figures unavailable". */
  figures: {
    status: LoanStatus
    totalOwedCentavos: number
    overdueCentavos: number
    unpaidPrincipalCentavos: number
    unpaidInterestCentavos: number
    unpaidPenaltyCentavos: number
    nextDue: NextDue | null
  } | null
  instalments: LedgerInstalment[]
  /** In the order they were entered. */
  entries: LedgerEntry[]
  /** Also given when figures is null. */
  cancellation: { date: string; reason: string } | null
  /** Offer "Cancel loan": not cancelled, no active payment, and the loan can be calculated. */
  canCancel: boolean
}

// A borrower's own loans (GET /api/my/loans and /api/my/loans/:id), borrower only and read only. Of
// people, only the borrower's and the lender's names are given; no reason, key or author ever is.

export interface MyLoanListItem {
  id: number
  releaseDate: string
  principalCentavos: number
  /** As in LoanListItem. */
  figures: LoanListItem['figures']
}

/** Every loan of the borrower, cancelled ones included, latest release first. Not paged. */
export interface MyLoanListResponse {
  asOf: string
  lenderName: string
  borrowerName: string
  loans: MyLoanListItem[]
}

export interface MyPayment {
  date: string
  cashCentavos: number
  undone: boolean
  /** Where it went. null for an undone payment, and when the loan cannot be calculated. */
  allocation: LedgerShare[] | null
}

/** A loan of another borrower, of any lender, answers 404 `not_found` like a missing one. */
export interface MyLoanLedgerResponse {
  asOf: string
  lenderName: string
  borrowerName: string
  loan: Omit<LoanLedgerResponse['loan'], 'borrower'>
  /** null when the loan cannot be calculated: show the terms and schedule with "figures unavailable". */
  figures: LoanLedgerResponse['figures']
  instalments: LedgerInstalment[]
  /** Payments only, in the order they were entered. */
  payments: MyPayment[]
  /** null unless the loan is cancelled. */
  cancelDate: string | null
}

export interface CancelLoanRequest {
  /** 1 to 500 code points after trimming, something visible; line breaks allowed (shared/loans.ts). */
  reason: string
  /** One per confirmation, resent on retry. */
  requestKey: string
}

export interface PaymentPreviewRequest {
  /** The day the money was paid: today in Manila or earlier, and not before the latest active payment. */
  date: string
  /** Leave out for "Mark as paid": the preview then uses what the oldest unpaid instalment owes on `date`. */
  amountCentavos?: number
}

/** What a preview gave, sent back with what was chosen. */
export interface Confirmation {
  /** `seq` of the preview. */
  seq: number
  /** One per confirmation, resent on retry. */
  requestKey: string
}

export interface RecordPaymentRequest extends Confirmation {
  date: string
  /** The preview's `cashCentavos`. */
  amountCentavos: number
}

/** Undo takes no input: the entry is in the path, and it is dated today in Manila by the server. */
export type UndoPreviewRequest = Record<string, never>

export type UndoPaymentRequest = Confirmation

/** The whole loan as of today. */
export interface LoanStanding {
  status: LoanStatus
  totalOwedCentavos: number
}

export interface EntryPreviewResponse {
  asOf: string
  /** The loan's highest entry number (0 with no entry): send it back to confirm. */
  seq: number
  /** The date of the entry that would be recorded. */
  date: string
  /** Of the new payment; for an undo, of the payment being undone. */
  cashCentavos: number
  /** The instalments the new payment would go to; for an undo, those the undone one went to. */
  allocation: LedgerShare[]
  before: LoanStanding
  after: LoanStanding
}

export interface PaymentPreviewResponse extends EntryPreviewResponse {
  /** The oldest unpaid instalment and what it still owes on `date`, penalty as of that date included. */
  row: { number: number; dueDate: string; unpaidCentavos: number; unpaidPenaltyCentavos: number }
}

/** An instalment that is due today or overdue (in its grace days too). */
export interface DueInstalment {
  loanId: number
  borrowerId: number
  borrowerName: string
  /** With the principal, tells a borrower's loans apart. */
  releaseDate: string
  principalCentavos: number
  number: number
  instalmentCount: number
  dueDate: string
  status: 'due_today' | 'overdue'
  /** Still unpaid, penalty included. */
  unpaidCentavos: number
  unpaidPenaltyCentavos: number
}

export interface DueListResponse {
  asOf: string
  /** Oldest due date first. Cancelled loans and paid instalments are left out. */
  instalments: DueInstalment[]
  dueTodayCentavos: number
  overdueCentavos: number
  /** Loans that cannot be calculated: say so on screen. Their amounts are in neither list nor totals. */
  uncalculated: { loanId: number; borrowerId: number; borrowerName: string }[]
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
  | 'invalid_loan_amount' // 400: new loan, this and the codes down to negative_interest
  | 'invalid_down_payment'
  | 'invalid_principal'
  | 'invalid_term'
  | 'invalid_schedule_type'
  | 'invalid_fee'
  | 'fees_too_high'
  | 'invalid_date'
  | 'release_in_future'
  | 'release_too_old'
  | 'first_due_out_of_range'
  | 'invalid_due_days'
  | 'first_due_not_due_day'
  | 'principal_part_not_positive'
  | 'negative_interest'
  | 'invalid_reason' // 400: cancel reason
  | 'invalid_amount' // 400: payment amount
  | 'date_in_future' // 400: entry date
  | 'date_before_release' // 400: entry date
  | 'amount_above_owed' // 400: payment above what was owed on its date
  | 'date_before_latest_payment' // 400: payment dated before the latest active payment
  | 'nothing_owed' // 409: payment on a fully paid loan
  | 'not_latest_payment' // 409: only the latest active payment can be undone
  | 'entry_not_reversible' // 409
  | 'entry_already_reversed' // 409
  | 'loan_changed' // 409: the loan changed since the preview; nothing was written
  | 'loan_cancelled' // 409: cancel, payment or undo on a cancelled loan
  | 'loan_has_payments' // 409: cancel with an active payment or payoff
  | 'request_key_conflict' // 409: the requestKey belongs to something else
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
    /** With `request_key_conflict` only: the lender's loan that used the key. */
    loanId?: number
  }
}
