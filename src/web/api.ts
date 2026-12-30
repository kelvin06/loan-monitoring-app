// Every call to the Worker goes through here.
import type {
  ApiErrorBody,
  ApiErrorCode,
  AuthResponse,
  Borrower,
  BorrowerDetailResponse,
  BorrowerListResponse,
  BorrowerResponse,
  CancelLoanRequest,
  ChangePasswordRequest,
  CreateBorrowerRequest,
  CreateBorrowerResponse,
  CreateLenderRequest,
  CreateLenderResponse,
  CreateLoanRequest,
  CreateLoanResponse,
  DueListResponse,
  EntryPreviewResponse,
  LedgerEntry,
  LedgerInstalment,
  LedgerShare,
  LenderResponse,
  LenderSelfResponse,
  LenderSettings,
  LenderListResponse,
  LenderSummary,
  LenderTotals,
  LoanFee,
  LoanLedgerResponse,
  LoanListItem,
  LoanListResponse,
  LoanPreviewResponse,
  LoanTermsRequest,
  MyLoanLedgerResponse,
  MyLoanListItem,
  MyLoanListResponse,
  MyPayment,
  NextDue,
  PaymentPreviewRequest,
  PaymentPreviewResponse,
  RecordPaymentRequest,
  ResetBorrowerPasswordResponse,
  ResetLenderPasswordResponse,
  SaveSettingsRequest,
  SaveSettingsResponse,
  ScheduleRow,
  SearchBorrowersRequest,
  SearchLoansRequest,
  SessionUser,
  SettingFee,
  SettingsResponse,
  SignInRequest,
  SignOutResponse,
  TemporaryPassword,
  UndoPaymentRequest,
  UpdateBorrowerRequest,
  UpdateLenderRequest,
} from '../shared/api'

/**
 * `code` is there when the Worker said what went wrong; without it there was no usable answer.
 * `loanId` comes with `request_key_conflict`: the loan that used the key.
 */
export type ApiFailure = { ok: false; code?: ApiErrorCode; message: string; loanId?: number }
export type ApiResult<T> = { ok: true; data: T } | ApiFailure

export const NO_ANSWER = 'Could not reach the server. Check that it is running, then try again.'
export const TIMED_OUT = 'The server did not answer in time. Check that it is running, then try again.'
export const UNEXPECTED = 'The server sent an answer the app did not expect.'

const TIMEOUT_MS = 10_000

function isErrorBody(body: unknown): body is ApiErrorBody {
  const error = (body as Partial<ApiErrorBody> | null)?.error
  return typeof error?.code === 'string' && typeof error.message === 'string'
}

/**
 * `isData` says whether a successful answer has the shape the contract promises. The session cookie
 * goes along because the request is to the app's own origin; the web app never reads it.
 */
async function request<T>(
  method: 'GET' | 'POST',
  path: string,
  isData: (body: unknown) => body is T,
  send?: object,
): Promise<ApiResult<T>> {
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  let response: Response
  let body: unknown

  try {
    response = await fetch(path, {
      method,
      headers: { Accept: 'application/json', ...(send && { 'Content-Type': 'application/json' }) },
      body: send && JSON.stringify(send),
      cache: 'no-store',
      signal,
    })
  } catch {
    return { ok: false, message: signal.aborted ? TIMED_OUT : NO_ANSWER }
  }

  try {
    body = await response.json()
  } catch {
    return { ok: false, message: signal.aborted ? TIMED_OUT : UNEXPECTED }
  }

  if (response.ok && isData(body)) return { ok: true, data: body }
  if (!response.ok && isErrorBody(body)) {
    const { code, message, loanId } = body.error
    return { ok: false, code, message, ...(typeof loanId === 'number' && { loanId }) }
  }
  return { ok: false, message: UNEXPECTED }
}

// What each role is told about itself once the password is its own.
const PROFILE_FIELDS = {
  admin: ['email'],
  lender: ['email', 'lenderName', 'lenderCode'],
  borrower: ['email', 'name', 'lenderName'],
} as const

function isSessionUser(value: unknown): value is SessionUser {
  const user = value as Record<string, unknown> | null | undefined
  const role = user?.role
  if (role !== 'admin' && role !== 'lender' && role !== 'borrower') return false
  if (user!.mustChangePassword === true) return true
  return user!.mustChangePassword === false && PROFILE_FIELDS[role].every((field) => typeof user![field] === 'string')
}

function isAuth(body: unknown): body is AuthResponse {
  return isSessionUser((body as Partial<AuthResponse> | null)?.user)
}

function isSignOut(body: unknown): body is SignOutResponse {
  return (body as Partial<SignOutResponse> | null)?.ok === true
}

export function getMe(): Promise<ApiResult<AuthResponse>> {
  return request('GET', '/api/auth/me', isAuth)
}

export function signIn(input: SignInRequest): Promise<ApiResult<AuthResponse>> {
  return request('POST', '/api/auth/sign-in', isAuth, input)
}

export function changePassword(input: ChangePasswordRequest): Promise<ApiResult<AuthResponse>> {
  return request('POST', '/api/auth/change-password', isAuth, input)
}

export function signOut(): Promise<ApiResult<SignOutResponse>> {
  return request('POST', '/api/auth/sign-out', isSignOut)
}

// Lender management. Admin only, apart from getLenderSelf.

function isLender(value: unknown): value is LenderSummary {
  const lender = value as Record<string, unknown> | null | undefined
  return (
    typeof lender?.id === 'number' &&
    typeof lender.code === 'string' &&
    typeof lender.name === 'string' &&
    typeof lender.email === 'string' &&
    (lender.status === 'active' || lender.status === 'suspended') &&
    typeof lender.borrowerCount === 'number'
  )
}

/** Counts and centavos: whole numbers, never below zero. */
const isWhole = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0

/** A day as YYYY-MM-DD. */
const isDay = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)

/** Null is an answer (these loans cannot be calculated); a missing field is not. */
function isTotals(value: unknown): value is LenderTotals | null {
  if (value === null) return true
  const totals = value as Partial<LenderTotals> | undefined
  return (
    isWhole(totals?.activeLoans) && isWhole(totals?.principalOutstandingCentavos) && isWhole(totals?.overdueCentavos)
  )
}

function isLenderList(body: unknown): body is LenderListResponse {
  const list = body as Partial<LenderListResponse> | null
  return (
    !!list &&
    isDay(list.asOf) &&
    Array.isArray(list.lenders) &&
    list.lenders.every((row) => isLender(row) && isTotals((row as { totals?: unknown }).totals))
  )
}

function isLenderResponse(body: unknown): body is LenderResponse {
  return isLender((body as Partial<LenderResponse> | null)?.lender)
}

function hasPassword(body: unknown): boolean {
  const { temporaryPassword, temporaryPasswordExpiresAt } = body as Partial<TemporaryPassword>
  return typeof temporaryPassword === 'string' && typeof temporaryPasswordExpiresAt === 'number'
}

function isResetPassword(body: unknown): body is ResetLenderPasswordResponse {
  return isLenderResponse(body) && hasPassword(body)
}

function isCreated(body: unknown): body is CreateLenderResponse {
  if (!isLenderResponse(body)) return false
  const { alreadyCreated } = body as Partial<CreateLenderResponse>
  return alreadyCreated === true || (alreadyCreated === false && isResetPassword(body))
}

function isLenderSelf(body: unknown): body is LenderSelfResponse {
  const lender = (body as Partial<LenderSelfResponse> | null)?.lender
  return (
    typeof lender?.name === 'string' &&
    typeof lender.code === 'string' &&
    (lender.passwordResetAt === null || typeof lender.passwordResetAt === 'number')
  )
}

export function getLenders(): Promise<ApiResult<LenderListResponse>> {
  return request('GET', '/api/lenders', isLenderList)
}

export function createLender(input: CreateLenderRequest): Promise<ApiResult<CreateLenderResponse>> {
  return request('POST', '/api/lenders', isCreated, input)
}

export function updateLender(id: number, input: UpdateLenderRequest): Promise<ApiResult<LenderResponse>> {
  return request('POST', `/api/lenders/${id}/update`, isLenderResponse, input)
}

export function setLenderStatus(id: number, action: 'suspend' | 'reactivate'): Promise<ApiResult<LenderResponse>> {
  return request('POST', `/api/lenders/${id}/${action}`, isLenderResponse)
}

export function resetLenderPassword(id: number): Promise<ApiResult<ResetLenderPasswordResponse>> {
  return request('POST', `/api/lenders/${id}/reset-password`, isResetPassword)
}

export function getLenderSelf(): Promise<ApiResult<LenderSelfResponse>> {
  return request('GET', '/api/lender/self', isLenderSelf)
}

// Borrower management. Lender only; the lender is always the signed-in one.

function isBorrower(value: unknown): value is Borrower {
  const borrower = value as Partial<Borrower> | null | undefined
  return (
    typeof borrower?.id === 'number' &&
    typeof borrower.name === 'string' &&
    typeof borrower.email === 'string' &&
    typeof borrower.mobile === 'string' &&
    (borrower.address === null || typeof borrower.address === 'string')
  )
}

/** Null is an answer (it cannot be calculated); a missing field is not. */
const isOwed = (value: unknown) => value === null || isWhole(value)

function isBorrowerList(body: unknown): body is BorrowerListResponse {
  const list = body as Partial<BorrowerListResponse> | null
  return (
    !!list &&
    isDay(list.asOf) &&
    Array.isArray(list.borrowers) &&
    isWhole(list.total) &&
    isWhole(list.page) &&
    isWhole(list.pageSize) &&
    list.pageSize! > 0 &&
    list.borrowers.every(
      (row) =>
        typeof row?.id === 'number' &&
        typeof row.name === 'string' &&
        typeof row.email === 'string' &&
        typeof row.mobile === 'string' &&
        isWhole(row.loanCount) &&
        isOwed(row.totalOwedCentavos),
    )
  )
}

function isLoan(value: unknown): boolean {
  const loan = value as Partial<BorrowerDetailResponse['loans'][number]> | null | undefined
  const figures = loan?.figures
  return (
    typeof loan?.id === 'number' &&
    isDay(loan.releaseDate) &&
    isWhole(loan.principalCentavos) &&
    (figures === null ||
      ((figures?.status === 'active' || figures?.status === 'fully_paid' || figures?.status === 'cancelled') &&
        isWhole(figures.totalOwedCentavos) &&
        isWhole(figures.overdueCentavos)))
  )
}

function isBorrowerDetail(body: unknown): body is BorrowerDetailResponse {
  const detail = body as Partial<BorrowerDetailResponse> | null
  return (
    !!detail &&
    isDay(detail.asOf) &&
    isBorrower(detail.borrower) &&
    isOwed(detail.totalOwedCentavos) &&
    Array.isArray(detail.loans) &&
    detail.loans.every(isLoan)
  )
}

function isBorrowerResponse(body: unknown): body is BorrowerResponse {
  return isBorrower((body as Partial<BorrowerResponse> | null)?.borrower)
}

function isBorrowerReset(body: unknown): body is ResetBorrowerPasswordResponse {
  return isBorrowerResponse(body) && hasPassword(body)
}

function isBorrowerCreated(body: unknown): body is CreateBorrowerResponse {
  if (!isBorrowerResponse(body)) return false
  const { alreadyCreated } = body as Partial<CreateBorrowerResponse>
  return alreadyCreated === true || (alreadyCreated === false && hasPassword(body))
}

/** A POST, so that no name or email is ever in a URL. */
export function searchBorrowers(input: SearchBorrowersRequest): Promise<ApiResult<BorrowerListResponse>> {
  return request('POST', '/api/borrowers/search', isBorrowerList, input)
}

export function createBorrower(input: CreateBorrowerRequest): Promise<ApiResult<CreateBorrowerResponse>> {
  return request('POST', '/api/borrowers', isBorrowerCreated, input)
}

export function getBorrower(id: number): Promise<ApiResult<BorrowerDetailResponse>> {
  return request('GET', `/api/borrowers/${id}`, isBorrowerDetail)
}

export function updateBorrower(id: number, input: UpdateBorrowerRequest): Promise<ApiResult<BorrowerResponse>> {
  return request('POST', `/api/borrowers/${id}/update`, isBorrowerResponse, input)
}

export function resetBorrowerPassword(id: number): Promise<ApiResult<ResetBorrowerPasswordResponse>> {
  return request('POST', `/api/borrowers/${id}/reset-password`, isBorrowerReset)
}

// The lender's loan defaults. Lender only; always the signed-in one.

function isFee(value: unknown): value is SettingFee {
  const fee = value as Record<string, unknown> | null | undefined
  if (typeof fee?.name !== 'string') return false
  return fee.kind === 'fixed' ? isWhole(fee.amountCentavos) : fee.kind === 'percent' && isWhole(fee.percentBp)
}

function isSettings(value: unknown): value is LenderSettings {
  const settings = value as Partial<LenderSettings> | null | undefined
  return (
    (settings?.method === 'flat' || settings?.method === 'diminishing') &&
    isWhole(settings.rateBp) &&
    isWhole(settings.penaltyBp) &&
    isWhole(settings.graceDays) &&
    Array.isArray(settings.fees) &&
    settings.fees.every(isFee)
  )
}

/** Null is an answer (never saved); a missing field is not. */
function isStoredSettings(body: unknown): body is SettingsResponse {
  const settings = (body as Partial<SettingsResponse> | null)?.settings
  return settings === null || isSettings(settings)
}

function isSavedSettings(body: unknown): body is SaveSettingsResponse {
  return isSettings((body as Partial<SaveSettingsResponse> | null)?.settings)
}

export function getSettings(): Promise<ApiResult<SettingsResponse>> {
  return request('GET', '/api/settings', isStoredSettings)
}

export function saveSettings(input: SaveSettingsRequest): Promise<ApiResult<SaveSettingsResponse>> {
  return request('POST', '/api/settings', isSavedSettings, input)
}

// A lender's loans. Lender only; always the signed-in one.

/** Every named field is a whole number, never below zero. */
const wholes = (value: unknown, ...names: string[]) =>
  typeof value === 'object' && value !== null && names.every((name) => isWhole((value as Record<string, unknown>)[name]))

const isLoanStatus = (value: unknown) => value === 'active' || value === 'fully_paid' || value === 'cancelled'
const isMethod = (value: unknown) => value === 'flat' || value === 'diminishing'
const isDays = (value: unknown) => value === null || (Array.isArray(value) && value.length === 2 && value.every(isWhole))
const isName = (value: unknown) => {
  const named = value as { id?: unknown; name?: unknown } | null | undefined
  return typeof named?.id === 'number' && typeof named.name === 'string'
}

function isLoanFee(value: unknown): value is LoanFee {
  const fee = value as Partial<LoanFee> | null | undefined
  return (
    typeof fee?.name === 'string' &&
    (fee.kind === 'fixed' ? fee.percentBp === null : fee.kind === 'percent' && isWhole(fee.percentBp)) &&
    isWhole(fee.amountCentavos)
  )
}

function isScheduleRow(value: unknown): value is ScheduleRow {
  return (
    wholes(value, 'number', 'principalCentavos', 'interestCentavos', 'totalCentavos', 'balanceCentavos') &&
    isDay((value as ScheduleRow).dueDate)
  )
}

const isNextDue = (value: unknown): value is NextDue | null =>
  value === null || (wholes(value, 'number', 'amountCentavos') && isDay((value as NextDue).dueDate))

function isPreview(body: unknown): body is LoanPreviewResponse {
  const answered = body as Partial<LoanPreviewResponse> | null
  const preview = answered?.preview
  return (
    !!answered &&
    isDay(answered.asOf) &&
    isName(answered.borrower) &&
    wholes(
      preview,
      'principalCentavos',
      'feeTotalCentavos',
      'moneyReleasedCentavos',
      'instalmentCount',
      'totalInterestCentavos',
      'totalToPayCentavos',
    ) &&
    typeof preview!.releaseIsPast === 'boolean' &&
    isDays(preview!.dueDays) &&
    Array.isArray(preview!.fees) &&
    preview!.fees.every(isLoanFee) &&
    Array.isArray(preview!.instalments) &&
    preview!.instalments.every(isScheduleRow)
  )
}

function isCreatedLoan(body: unknown): body is CreateLoanResponse {
  const created = body as Partial<CreateLoanResponse> | null
  return !!created && isWhole(created.loanId) && typeof created.alreadyCreated === 'boolean'
}

/** A row's figures. Null is an answer (it cannot be calculated); a missing field is not. */
const isListFigures = (figures: LoanListItem['figures'] | undefined) =>
  figures === null ||
  (isLoanStatus(figures?.status) &&
    wholes(figures, 'totalOwedCentavos', 'overdueCentavos') &&
    isNextDue(figures!.nextDue))

function isListedLoan(value: unknown): value is LoanListItem {
  if (!wholes(value, 'id', 'borrowerId', 'principalCentavos')) return false
  const { borrowerName, releaseDate, figures } = value as LoanListItem
  return typeof borrowerName === 'string' && isDay(releaseDate) && isListFigures(figures)
}

function isLoanList(body: unknown): body is LoanListResponse {
  const list = body as Partial<LoanListResponse> | null
  return (
    !!list &&
    isDay(list.asOf) &&
    wholes(list, 'total', 'page', 'pageSize') &&
    list.pageSize! > 0 &&
    Array.isArray(list.loans) &&
    list.loans.every(isListedLoan)
  )
}

const INSTALMENT_STATUSES = ['paid', 'overdue', 'due_today', 'partial', 'upcoming']

function isLedgerInstalment(value: unknown): value is LedgerInstalment {
  if (!isScheduleRow(value)) return false
  const { state } = value as LedgerInstalment
  return (
    state === null ||
    (wholes(
      state,
      'penaltyCentavos',
      'unpaidPenaltyCentavos',
      'unpaidInterestCentavos',
      'unpaidPrincipalCentavos',
      'unpaidCentavos',
    ) &&
      (state.status === null || INSTALMENT_STATUSES.includes(state.status)))
  )
}

const isShares = (value: unknown): value is LedgerShare[] =>
  Array.isArray(value) &&
  value.every((share) => wholes(share, 'number', 'penaltyCentavos', 'interestCentavos', 'principalCentavos'))

function isEntry(value: unknown): value is LedgerEntry {
  if (!wholes(value, 'id', 'cashCentavos', 'discountCentavos')) return false
  const { type, date, reason, reversesEntryId, reversed, allocation } = value as LedgerEntry
  return (
    ['payment', 'payoff', 'reversal', 'cancel'].includes(type) &&
    isDay(date) &&
    (reason === null || typeof reason === 'string') &&
    (reversesEntryId === null || isWhole(reversesEntryId)) &&
    typeof reversed === 'boolean' &&
    (allocation === null || (isShares(allocation?.cash) && isShares(allocation.discount)))
  )
}

/** A loan's terms and fees, as both ledgers give them. */
function isTerms(value: unknown): boolean {
  const loan = value as MyLoanLedgerResponse['loan']
  return (
    wholes(
      loan,
      'id',
      'loanAmountCentavos',
      'downPaymentCentavos',
      'principalCentavos',
      'feeTotalCentavos',
      'moneyReleasedCentavos',
      'totalInterestCentavos',
      'rateBp',
      'termMonths',
      'penaltyBp',
      'graceDays',
    ) &&
    isMethod(loan.method) &&
    (loan.scheduleType === 'monthly' || loan.scheduleType === 'semi_monthly') &&
    isDays(loan.dueDays) &&
    isDay(loan.releaseDate) &&
    isDay(loan.firstDueDate) &&
    Array.isArray(loan.fees) &&
    loan.fees.every(isLoanFee)
  )
}

/** As for a row, with what is owed broken down. */
const isFigures = (figures: LoanLedgerResponse['figures'] | undefined) =>
  figures === null ||
  (isLoanStatus(figures?.status) &&
    wholes(
      figures,
      'totalOwedCentavos',
      'overdueCentavos',
      'unpaidPrincipalCentavos',
      'unpaidInterestCentavos',
      'unpaidPenaltyCentavos',
    ) &&
    isNextDue(figures!.nextDue))

function isLedger(body: unknown): body is LoanLedgerResponse {
  const ledger = body as Partial<LoanLedgerResponse> | null
  const cancellation = ledger?.cancellation
  return (
    !!ledger &&
    isDay(ledger.asOf) &&
    isTerms(ledger.loan) &&
    isName(ledger.loan!.borrower) &&
    isFigures(ledger.figures) &&
    Array.isArray(ledger.instalments) &&
    ledger.instalments.every(isLedgerInstalment) &&
    Array.isArray(ledger.entries) &&
    ledger.entries.every(isEntry) &&
    (cancellation === null || (isDay(cancellation?.date) && typeof cancellation!.reason === 'string')) &&
    typeof ledger.canCancel === 'boolean'
  )
}

/** Writes nothing: what a loan with these terms would be. */
export function previewLoan(borrowerId: number, input: LoanTermsRequest): Promise<ApiResult<LoanPreviewResponse>> {
  return request('POST', `/api/borrowers/${borrowerId}/loans/preview`, isPreview, input)
}

export function createLoan(borrowerId: number, input: CreateLoanRequest): Promise<ApiResult<CreateLoanResponse>> {
  return request('POST', `/api/borrowers/${borrowerId}/loans`, isCreatedLoan, input)
}

/** A POST, so that no name or email is ever in a URL. */
export function searchLoans(input: SearchLoansRequest): Promise<ApiResult<LoanListResponse>> {
  return request('POST', '/api/loans/search', isLoanList, input)
}

export function getLoan(id: number): Promise<ApiResult<LoanLedgerResponse>> {
  return request('GET', `/api/loans/${id}`, isLedger)
}

export function cancelLoan(id: number, input: CancelLoanRequest): Promise<ApiResult<LoanLedgerResponse>> {
  return request('POST', `/api/loans/${id}/cancel`, isLedger, input)
}

// Payments and undoing them. A preview writes nothing; the write sends back what it showed.

const isStanding = (value: unknown) =>
  wholes(value, 'totalOwedCentavos') && isLoanStatus((value as { status?: unknown }).status)

function isEntryPreview(body: unknown): body is EntryPreviewResponse {
  if (!wholes(body, 'seq', 'cashCentavos')) return false
  const { asOf, date, allocation, before, after } = body as EntryPreviewResponse
  return isDay(asOf) && isDay(date) && isShares(allocation) && isStanding(before) && isStanding(after)
}

function isPaymentPreview(body: unknown): body is PaymentPreviewResponse {
  if (!isEntryPreview(body)) return false
  const { row } = body as PaymentPreviewResponse
  return wholes(row, 'number', 'unpaidCentavos', 'unpaidPenaltyCentavos') && isDay(row.dueDate)
}

function isDueList(body: unknown): body is DueListResponse {
  if (!wholes(body, 'dueTodayCentavos', 'overdueCentavos')) return false
  const { asOf, instalments, uncalculated } = body as DueListResponse
  const named = (row: unknown) =>
    wholes(row, 'loanId', 'borrowerId') && typeof (row as { borrowerName?: unknown }).borrowerName === 'string'
  return (
    isDay(asOf) &&
    Array.isArray(instalments) &&
    instalments.every(
      (row) =>
        named(row) &&
        wholes(row, 'number', 'instalmentCount', 'unpaidCentavos', 'unpaidPenaltyCentavos', 'principalCentavos') &&
        isDay(row.releaseDate) &&
        isDay(row.dueDate) &&
        (row.status === 'due_today' || row.status === 'overdue'),
    ) &&
    Array.isArray(uncalculated) &&
    uncalculated.every(named)
  )
}

export function previewPayment(id: number, input: PaymentPreviewRequest): Promise<ApiResult<PaymentPreviewResponse>> {
  return request('POST', `/api/loans/${id}/payments/preview`, isPaymentPreview, input)
}

export function recordPayment(id: number, input: RecordPaymentRequest): Promise<ApiResult<LoanLedgerResponse>> {
  return request('POST', `/api/loans/${id}/payments`, isLedger, input)
}

export function previewUndo(id: number, entryId: number): Promise<ApiResult<EntryPreviewResponse>> {
  return request('POST', `/api/loans/${id}/entries/${entryId}/reverse/preview`, isEntryPreview, {})
}

export function undoPayment(
  id: number,
  entryId: number,
  input: UndoPaymentRequest,
): Promise<ApiResult<LoanLedgerResponse>> {
  return request('POST', `/api/loans/${id}/entries/${entryId}/reverse`, isLedger, input)
}

export function getDueList(): Promise<ApiResult<DueListResponse>> {
  return request('GET', '/api/lender/due', isDueList)
}

// A borrower's own loans. Borrower only, read only; the Worker takes who is asking from the session.

/** What both answers say about who they are for. */
function isOwnAnswer(body: unknown): boolean {
  const { asOf, lenderName, borrowerName } = (body ?? {}) as Partial<MyLoanListResponse>
  return isDay(asOf) && typeof lenderName === 'string' && typeof borrowerName === 'string'
}

function isMyListedLoan(value: unknown): value is MyLoanListItem {
  if (!wholes(value, 'id', 'principalCentavos')) return false
  const { releaseDate, figures } = value as MyLoanListItem
  return isDay(releaseDate) && isListFigures(figures)
}

function isMyLoanList(body: unknown): body is MyLoanListResponse {
  if (!isOwnAnswer(body)) return false
  const { loans } = body as Partial<MyLoanListResponse>
  return Array.isArray(loans) && loans.every(isMyListedLoan)
}

function isMyPayment(value: unknown): value is MyPayment {
  if (!wholes(value, 'cashCentavos')) return false
  const { date, undone, allocation } = value as MyPayment
  return isDay(date) && typeof undone === 'boolean' && (allocation === null || isShares(allocation))
}

function isMyLedger(body: unknown): body is MyLoanLedgerResponse {
  if (!isOwnAnswer(body)) return false
  const { loan, figures, instalments, payments, cancelDate } = body as Partial<MyLoanLedgerResponse>
  return (
    isTerms(loan) &&
    isFigures(figures) &&
    Array.isArray(instalments) &&
    instalments.every(isLedgerInstalment) &&
    Array.isArray(payments) &&
    payments.every(isMyPayment) &&
    (cancelDate === null || isDay(cancelDate))
  )
}

export function getMyLoans(): Promise<ApiResult<MyLoanListResponse>> {
  return request('GET', '/api/my/loans', isMyLoanList)
}

export function getMyLoan(id: number): Promise<ApiResult<MyLoanLedgerResponse>> {
  return request('GET', `/api/my/loans/${id}`, isMyLedger)
}
