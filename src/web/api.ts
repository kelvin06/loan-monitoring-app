// Every call to the Worker goes through here.
import type {
  ApiErrorBody,
  ApiErrorCode,
  AuthResponse,
  ChangePasswordRequest,
  CreateLenderRequest,
  CreateLenderResponse,
  LenderListResponse,
  LenderResponse,
  LenderSelfResponse,
  LenderSummary,
  LenderTotals,
  ResetLenderPasswordResponse,
  SessionUser,
  SignInRequest,
  SignOutResponse,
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

function isResetPassword(body: unknown): body is ResetLenderPasswordResponse {
  if (!isLenderResponse(body)) return false
  const { temporaryPassword, temporaryPasswordExpiresAt } = body as Partial<ResetLenderPasswordResponse>
  return typeof temporaryPassword === 'string' && typeof temporaryPasswordExpiresAt === 'number'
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
