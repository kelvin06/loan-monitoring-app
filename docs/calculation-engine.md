# Calculation engine

`src/worker/engine/` computes every figure in `loan-rules.md`. It has no database and no clock: "today" (`asOf`, Asia/Manila) is passed in. Money is whole centavos; every multiplication or division of money is done on BigInt.

| File | Does |
|---|---|
| `schedule.ts` | `planLoan(terms, asOf)`: limits, fees, money released, the schedule and due dates |
| `replay.ts` | `replayLoan(loan, asOf)`: penalties, allocation, payoff discount, reversals, statuses, total owed, overdue |
| `entries.ts` | `checkPayment`, `checkPayoff`, `checkReversal`, `checkCancel`: may a new entry be recorded |
| `totals.ts` | `lenderTotals(loans, asOf)`: active loans, principal outstanding, overdue |
| `dates.ts`, `money.ts`, `refusal.ts` | calendar days, rounding, refusal codes and errors |

The app records no payoff (loan-rules.md, revision of 2026-12-30): `checkPayoff` and the payoff discount stay here unused. Date order and "only the latest payment can be undone" are rules of the Worker (`entries.ts`), not of the engine.

A new entry takes its place in replay order: by date, then entry order, so last on its date. It is refused if it is more than what is owed at that point, or if the replay of everything would then leave cash that no instalment needs (U4).

A cancelled loan owes nothing: no penalties, no overdue, not counted in any total, and its instalments have no status.

## Refusals

The checks run in the order of the table rows and **one code** is answered: the first that applies.

### `planLoan`

| Code | When |
|---|---|
| `invalid_loan_amount` | not a whole number of centavos from 0.01 to 10,000,000.00 |
| `invalid_down_payment` | below 0, or not below the loan amount |
| `invalid_principal` | outside 100.00 to 1,000,000.00 |
| `invalid_rate` | outside 0 to 2000 bp |
| `invalid_term` | outside 1 to 60 months |
| `invalid_method` | not `flat` or `diminishing` |
| `invalid_schedule_type` | not `monthly` or `semi_monthly` |
| `invalid_penalty` | outside 0 to 2500 bp |
| `invalid_grace` | outside 0 to 30 days |
| `too_many_fees` | more than 10 |
| `invalid_fee` | a name with no visible character, a fixed amount not above 0, or a percent outside 1 to 10000 bp |
| `fees_too_high` | the fees together are not below the principal (money released would not be above 0) |
| `invalid_date` | release or first due date is not a real day |
| `release_in_future` | release after today |
| `release_too_old` | release before the same day 5 years ago (from 29 Feb, before 28 Feb) |
| `first_due_out_of_range` | not 1 to 60 days after release |
| `invalid_due_days` | semi-monthly: not two different days of 1 to 31, or both 28 or higher. Monthly: days were given |
| `first_due_not_due_day` | semi-monthly: the first due date is neither of the days, nor a short month's last day standing for one |
| `principal_part_not_positive` | an instalment's principal part would be 0 or less |
| `negative_interest` | an instalment's interest part would be below 0 (E10) |

An instalment total of zero or less cannot get past the last two rows, so it has no code of its own.

### `checkPayment` and `checkPayoff`

| Code | Payment | Payoff |
|---|---|---|
| `invalid_date` | yes | yes |
| `loan_cancelled` | yes | yes |
| `loan_has_payoff` (an active one, whatever the date) | yes | yes |
| `date_in_future` | yes | yes |
| `date_before_release` | yes | yes |
| `payoff_before_payment` (before the latest active payment) | - | yes |
| `invalid_amount` | cash not a whole number above 0 | discount not a whole number of 0 or more |
| `nothing_owed` (the loan is fully paid today) | yes | yes |
| `amount_above_owed` (on the payment date) | yes | - |
| `discount_above_owed` | - | yes |
| `reason_required` (discount above 0) | - | yes |
| `would_leave_excess` (U4) | yes | - |

### `checkReversal`

`invalid_date`, `loan_cancelled`, `entry_not_found` (not an entry of this loan), `entry_not_reversible` (a reversal or cancellation), `entry_already_reversed`, `loan_has_payoff` (a payment, while a payoff is active), `date_in_future`, `date_before_release`, `reason_required`.

### `checkCancel`

`invalid_date`, `loan_cancelled`, `loan_has_payments` (an active payment or payoff), `date_in_future`, `date_before_release`, `reason_required`.

A reason is blank when it has no visible character.

## Inconsistent data

`replayLoan` throws `InconsistentLoan` instead of computing from data the rules could not have produced: cash left over, a payoff whose cash plus discount is not what was owed, instalments missing or not adding up to the principal, an entry dated outside release to today, or entries that contradict each other. The messages are fixed texts with no value from the data. The `check...` functions throw the same error. A caller that records entries (step 6) must not turn it into a refusal.

The admin list answers `totals: null` for a lender with such a loan, logs the lender id and the fixed message, and computes the other lenders as usual.

## Cost of the admin totals

Totals are computed on each request from the saved rows, not cached. `GET /api/lenders` reads every loan, instalment and entry of every lender in one batch and replays each loan, so its cost grows with all of them.

Measured only with Node on a development machine, for 1,000 loans with half their instalments paid: about 20 ms at 6 instalments, 40 ms at 12, and 640 ms at 120. **Not measured on a Worker.** The free plan allows little CPU time per request (10 ms as far as we know, not checked) and limits D1 rows read per day, so a few hundred loans may already be too many there. Measure before deployment; the way out is a summary table that can be rebuilt from the entries.
