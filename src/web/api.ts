// Every call to the Worker goes through here.
import type {
  ApiErrorBody,
  ApiErrorCode,
  AuthResponse,
  Borrower,
  BorrowerDetailResponse,
  BorrowerListResponse,
  BorrowerResponse,
  ChangePasswordRequest,
  CreateBorrowerRequest,
  CreateBorrowerResponse,
  CreateLenderRequest,
  CreateLenderResponse,
  LenderListResponse,
  LenderResponse,
  LenderSelfResponse,
  LenderSettings,
  LenderSummary,
  LenderTotals,
  ResetBorrowerPasswordResponse,
  ResetLenderPasswordResponse,
  SaveSettingsRequest,
  SaveSettingsResponse,
  SearchBorrowersRequest,
  SessionUser,
  SettingFee,
  SettingsResponse,
  SignInRequest,
  SignOutResponse,
  TemporaryPassword,
  UpdateBorrowerRequest,
  UpdateLenderRequest,
} from '../shared/api'

/** `code` is there when the Worker said what went wrong; without it there was no usable answer. */
export type ApiFailure = { ok: false; code?: ApiErrorCode; message: string }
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
  if (!response.ok && isErrorBody(body)) return { ok: false, code: body.error.code, message: body.error.message }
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

/** Null is an answer (these loans cannot be calculated); a missing field is not. */
function isTotals(value: unknown): value is LenderTotals | null {
  if (value === null) return true
  const totals = value as Partial<LenderTotals> | undefined
  return (
    isWhole(totals?.activeLoans) && isWhole(totals?.principalOutstandingCentavos) && isWhole(totals?.overdueCentavos)
  )
}

function isLenderList(body: unknown): body is LenderListResponse {
  const lenders = (body as Partial<LenderListResponse> | null)?.lenders
  return Array.isArray(lenders) && lenders.every((row) => isLender(row) && isTotals((row as { totals?: unknown }).totals))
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
    Array.isArray(list?.borrowers) &&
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
    /^\d{4}-\d{2}-\d{2}$/.test(String(loan.releaseDate)) &&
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
    isBorrower(detail?.borrower) &&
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
