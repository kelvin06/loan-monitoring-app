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
  invalid_loan_amount: { status: 400, message: 'Enter a loan amount above 0, at most PHP 10,000,000.00, with at most two decimals.' },
  invalid_down_payment: { status: 400, message: 'The down payment must be 0 or more and less than the loan amount.' },
  invalid_principal: { status: 400, message: 'The loan amount less the down payment must be from PHP 100.00 to 1,000,000.00.' },
  invalid_term: { status: 400, message: 'Enter a term of 1 to 60 whole months.' },
  invalid_schedule_type: { status: 400, message: 'Choose a monthly or semi-monthly schedule.' },
  invalid_fee: { status: 400, message: 'Give each fee a name and an amount or percent above zero.' },
  fees_too_high: { status: 400, message: 'The fees together must be less than the principal.' },
  invalid_date: { status: 400, message: 'Enter real dates as year, month and day.' },
  release_in_future: { status: 400, message: 'The release date cannot be in the future.' },
  release_too_old: { status: 400, message: 'The release date cannot be more than 5 years ago.' },
  first_due_out_of_range: { status: 400, message: 'The first due date must be 1 to 60 days after the release date.' },
  invalid_due_days: {
    status: 400,
    message: 'Semi-monthly loans need two different due days from 1 to 31, not both 28 or higher. Monthly loans have none.',
  },
  first_due_not_due_day: { status: 400, message: 'The first due date must fall on one of the two due days.' },
  principal_part_not_positive: {
    status: 400,
    message: 'These terms give an instalment with no principal. Change the amount, rate or term.',
  },
  negative_interest: {
    status: 400,
    message: 'These terms give an instalment with negative interest. Change the amount, rate or term.',
  },
  invalid_reason: { status: 400, message: 'Enter a reason of 1 to 500 characters that can be seen.' },
  invalid_amount: { status: 400, message: 'Enter an amount above 0, with at most two decimals.' },
  date_in_future: { status: 400, message: 'The date cannot be in the future.' },
  date_before_release: { status: 400, message: 'The date cannot be before the release date.' },
  amount_above_owed: { status: 400, message: 'The amount is more than what was owed on that date.' },
  discount_above_owed: { status: 400, message: 'The discount is more than what is owed on that date.' },
  nothing_owed: {
    status: 409,
    message: 'This loan is fully paid. To enter an earlier payment, reverse the later payment or the payoff first.',
  },
  loan_has_payoff: { status: 409, message: 'This loan was paid off. Reverse the payoff first.' },
  payoff_before_payment: {
    status: 409,
    message: 'The payoff date cannot be before the latest payment. Use that date or later, or reverse the payment first.',
  },
  would_leave_excess: {
    status: 409,
    message:
      'With this payment, part of a later payment would have no instalment to go to. Reverse the later payment first, then record this one.',
  },
  entry_not_reversible: { status: 409, message: 'Only a payment or payoff can be reversed.' },
  entry_already_reversed: { status: 409, message: 'This entry is already reversed.' },
  loan_changed: {
    status: 409,
    message: 'This loan changed after the figures were shown. Nothing was recorded. Check the new figures.',
  },
  loan_cancelled: { status: 409, message: 'This loan is already cancelled.' },
  loan_has_payments: { status: 409, message: 'This loan has payments. Reverse them before cancelling it.' },
  request_key_conflict: { status: 409, message: 'This form was already used. Check the loan before trying again.' },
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
export function apiError(c: Context, code: ApiErrorCode, message = errors[code].message, loanId?: number): Response {
  const { status } = errors[code]
  return c.json<ApiErrorBody>({ error: { code, message, loanId } }, status)
}
