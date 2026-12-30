// Why the engine says no. The table with the check order is in docs/calculation-engine.md.

export type ScheduleRefusal =
  | 'invalid_loan_amount'
  | 'invalid_down_payment'
  | 'invalid_principal'
  | 'invalid_rate'
  | 'invalid_term'
  | 'invalid_method'
  | 'invalid_schedule_type'
  | 'invalid_penalty'
  | 'invalid_grace'
  | 'too_many_fees'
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

export type EntryRefusal =
  | 'invalid_date'
  | 'loan_cancelled'
  | 'entry_not_found'
  | 'entry_not_reversible'
  | 'entry_already_reversed'
  | 'loan_has_payoff'
  | 'loan_has_payments'
  | 'date_in_future'
  | 'date_before_release'
  | 'payoff_before_payment'
  | 'invalid_amount'
  | 'nothing_owed'
  | 'amount_above_owed'
  | 'discount_above_owed'
  | 'reason_required'
  | 'would_leave_excess'

export type Refused<Code> = { ok: false; code: Code }

export const refuse = <Code>(code: Code): Refused<Code> => ({ ok: false, code })

/**
 * Stored data that the rules could not have produced. No figure is computed from it. The message is
 * one of a few fixed texts and never carries a value from the data.
 */
export class InconsistentLoan extends Error {
  constructor(what: string) {
    super(`inconsistent loan data: ${what}`)
    this.name = 'InconsistentLoan'
  }
}

/** A payment has more cash than there is left to pay (U4). */
export class ExcessCash extends InconsistentLoan {
  constructor() {
    super('a payment has more cash than there is to pay')
  }
}
