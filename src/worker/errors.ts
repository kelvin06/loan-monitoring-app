import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { ApiErrorBody, ApiErrorCode } from '../shared/api'

const errors: Record<ApiErrorCode, { status: ContentfulStatusCode; message: string }> = {
  invalid_request: { status: 400, message: 'The request is not complete or not readable.' },
  password_length: { status: 400, message: 'Use a password of 10 to 128 characters.' },
  password_unchanged: { status: 400, message: 'The new password must be different from the current one.' },
  wrong_password: { status: 400, message: 'The current password is wrong.' },
  invalid_name: { status: 400, message: 'Enter a name of 1 to 100 characters that can be seen.' },
  invalid_email: { status: 400, message: 'Enter an email address in plain letters and numbers, without spaces.' },
  invalid_mobile: { status: 400, message: 'Enter a mobile number with at least 7 digits, using only digits, spaces, + and -.' },
  invalid_address: { status: 400, message: 'Enter the address on one line, in at most 200 characters.' },
  invalid_method: { status: 400, message: 'Choose flat or diminishing interest.' },
  invalid_rate: { status: 400, message: 'Enter a monthly rate from 0% to 20%, with at most two decimals.' },
  invalid_penalty: { status: 400, message: 'Enter a penalty from 0% to 25%, with at most two decimals.' },
  invalid_grace_days: { status: 400, message: 'Enter grace days as a whole number from 0 to 30.' },
  too_many_fees: { status: 400, message: 'Use at most 10 fees.' },
  invalid_fee_name: { status: 400, message: 'Give each fee a name of 1 to 60 characters that can be seen.' },
  duplicate_fee_name: { status: 400, message: 'Give each fee a different name.' },
  invalid_fee_amount: { status: 400, message: 'Enter a fee amount from PHP 0.01 to 999,999.99.' },
  invalid_fee_percent: { status: 400, message: 'Enter a fee percent from 0.01% to 100%, with at most two decimals.' },
  unauthorized: { status: 401, message: 'Sign in to continue.' },
  invalid_credentials: { status: 401, message: 'The sign-in details are wrong.' },
  forbidden_origin: { status: 403, message: 'This request did not come from the app.' },
  forbidden: { status: 403, message: 'Your account cannot do this.' },
  password_change_required: { status: 403, message: 'Change your temporary password first.' },
  temp_password_expired: { status: 403, message: 'Your temporary password has expired. Ask for a new one.' },
  lender_suspended: { status: 403, message: 'This lender account is suspended.' },
  not_found: { status: 404, message: 'Not found.' },
  method_not_allowed: { status: 405, message: 'Method not allowed.' },
  email_taken: { status: 409, message: 'That email is already used by another account.' },
  payload_too_large: { status: 413, message: 'The request is too large.' },
  locked: { status: 429, message: 'Too many failed attempts. Try again in 15 minutes.' },
  db_unavailable: { status: 503, message: 'The database is not available.' },
  sign_in_unavailable: { status: 503, message: 'Sign-in is not available. The server is not set up.' },
  internal_error: { status: 500, message: 'Something went wrong.' },
}

/** `message` replaces the usual one where a code covers cases that need different words. */
export function apiError(c: Context, code: ApiErrorCode, message = errors[code].message): Response {
  const { status } = errors[code]
  return c.json<ApiErrorBody>({ error: { code, message } }, status)
}
