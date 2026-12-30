# Loan rules

This sheet says how the loan app computes and records money. Builders and QA use it as the reference, and the worked examples are meant to become test fixtures. All names and amounts are invented.

**Legal note:** legal duties (disclosure to borrowers, limits on interest, fees and penalties, data privacy) are **unchecked**. Nothing here is a statement of law, and the limits below are app limits, not legal limits.

Codes in brackets (1-8, U1-U9, P1-P10, T1-T11) point to the approved spec. Where a U or T rule is more precise than a P rule, the U or T rule applies.

## Scope

- A new app for the Philippines. Money is in Philippine pesos (PHP). Web only. It runs on the Cloudflare free tier: Vue, a TypeScript API on Workers and the D1 database. (1)
- One Admin over many Lenders. (2)
- Version 1 includes partial payments, advance payments, down payment and fees (8), and late penalties (5).

## Glossary

| Word | Meaning |
|---|---|
| Admin | Creates and suspends lenders and sees totals per lender. |
| Lender | Creates borrowers, loans and their own settings, and records payments. |
| Borrower | Views their own loans and ledger. A borrower record belongs to one lender. |
| Loan amount | The amount before the down payment. |
| Down payment | The part of the loan amount that lowers the principal. |
| Principal | Loan amount minus down payment. Interest is computed on it. |
| Fees | Charges taken out of the money released. |
| Money released | Principal minus fees. |
| Term | Length of the loan in whole months. |
| n | Number of instalments. |
| Instalment | One scheduled amount: a principal part plus an interest part, with a due date. A penalty can be added to it. |
| Due date (D) | The date an instalment is due. |
| Grace days (g) | Days after D in which a payment still counts as on time. |
| Penalty | A one-time charge on a late instalment. |
| Basis point (bp) | One hundredth of a percent. 5.00% = 500 bp. |
| Principal balance | The principal left in the **schedule** after an instalment. It ends at 0.00. It does not change with payments. (T11) |
| Total owed | Unpaid principal + unpaid interest + unpaid penalties, over the whole loan. (T11) |
| Payment date | The date the money was paid. It can be earlier than the date the lender enters it. |
| Active payment | A payment that has not been reversed. |
| Replay | Recomputing the loan from its schedule and its active payments. |
| Payoff | One action that closes a loan, with an optional discount. |

## Roles and actions

"Own" means the lender's own records, or the borrower's own loans. Every lender record belongs to one lender. A lender is refused every read and every write on another lender's borrowers, loans, ledgers, payments and settings. A borrower is refused every other borrower's records, and every write except changing their own password and signing out. (U8)

| Action | Admin | Lender | Borrower | Signed out |
|---|---|---|---|---|
| Create a lender | Yes | Refused | Refused | Refused |
| Suspend or reactivate a lender | Yes | Refused | Refused | Refused |
| See the Admin overview (counts and totals per lender) | Yes | Refused | Refused | Refused |
| See borrower names or ledgers | Refused | Own only | Own only | Refused |
| Create a borrower record | Refused | Own only | Refused | Refused |
| View lender settings | Refused | Own only | Refused | Refused |
| Change lender settings | Refused | Own only | Refused | Refused |
| Create a loan (with down payment and fees) | Refused | Own only | Refused | Refused |
| View a loan, schedule and ledger | Refused | Own only | Own only | Refused |
| Record a payment | Refused | Own only | Refused | Refused |
| Pay off a loan, with or without discount | Refused | Own only | Refused | Refused |
| Reverse a payment or payoff | Refused | Own only | Refused | Refused |
| Cancel a loan | Refused | Own only | Refused | Refused |
| Change loan terms or dates after saving | Refused | Refused | Refused | Refused |
| Edit or delete a payment | Refused | Refused | Refused | Refused |
| Delete a loan | Refused | Refused | Refused | Refused |
| Give a discount or waive a penalty outside a payoff | Refused | Refused | Refused | Refused |
| Edit a borrower record | Refused | Own only | Refused | Refused |
| Edit a lender | Yes | Refused | Refused | Refused |
| Issue a borrower a new temporary password | Refused | Own only | Refused | Refused |
| Issue a lender a new temporary password | Yes | Refused | Refused | Refused |
| Change own password | Own only | Own only | Own only | Refused |
| Sign out | Yes | Yes | Yes | Refused |

Edits are logged, and no borrower record or lender is ever removed. Sign-in and temporary passwords are described in data-model.md. While a lender is suspended, its borrowers can still change their own password and sign out, but cannot be issued a new temporary password until reactivation.

**Admin view (U7).** For each lender: number of borrowers, number of active loans, principal outstanding and overdue amount. No borrower names and no ledgers.

**Suspended lender (U6).** The lender cannot sign in and cannot write anything. Its borrowers can still view their loans. Penalties keep computing. Reactivation restores the lender's access.

## Loan inputs and limits

| Input | Allowed | Notes |
|---|---|---|
| Principal | PHP 100.00 to 1,000,000.00 | Loan amount minus down payment |
| Monthly rate | 0.00% to 20.00% (0-2000 bp) | Two decimals of percent. Zero is allowed |
| Term | 1 to 60 whole months | |
| Interest method | Flat or diminishing | Chosen per loan (3) |
| Schedule | Monthly or semi-monthly | (4) |
| Release date | Required; today or earlier, at most 5 years back | A future date is refused. A past date is allowed with a warning. The same day 5 years before today (Manila) is the oldest; from 29 Feb that is 28 Feb |
| First due date | After the release date and at most 60 days after it | Chosen by the lender |
| Semi-monthly due days | Two different days of the month | See due dates |
| Penalty | 0.00% to 25.00% (0-2500 bp) | Set by the lender (5) |
| Grace days | 0 to 30 | Set by the lender (5) |
| Fees | At most 10, total below the principal | Named; fixed amount or percent of principal |
| Down payment | 0.00 up to less than the loan amount | The principal must still be within its range |

**Also refused:** any schedule with an instalment whose principal part is zero or less, whose total is zero or less, or whose interest part is negative (see E10). Money released must be above 0.00. (U1, T4)

**Past release date.** Instalments whose penalty date has already passed show their penalty in the replay until payments dated in time are entered.

**Locked terms (P9, T9).** All money terms and dates are copied onto the loan when it is saved and cannot be changed. A later change to lender settings affects new loans only.

## Money and rounding

- Money is stored as whole centavos. Rates are stored as whole basis points. No floating point is used. (P2)
- Rounding is half up to the centavo: half a centavo or more goes up.
- Instalment parts are rounded one by one, and the last instalment absorbs the difference so that totals match exactly. The difference can be up or down.
- Values that are rounded: flat total interest, flat principal and interest parts, the diminishing payment A, each diminishing period interest, each percent fee and each penalty.

## Flat interest (T1, T3)

1. Total interest I = round half up(principal x monthly bp x months / 10000), computed once.
2. n = months for monthly; n = 2 x months for semi-monthly. (P3)
3. Principal part = round half up(principal / n). Interest part = round half up(I / n).
4. Instalment = principal part + interest part.
5. Last instalment: principal = principal - (n - 1) x principal part; interest = I - (n - 1) x interest part.

For semi-monthly loans the period rate is exactly half the monthly rate. The formula in step 1 uses months, so the total is the same as 2 x months periods at half the rate.

## Diminishing balance, equal payments (T2, T3)

1. Period rate r = monthly bp / 10000 for monthly; monthly bp / 20000 for semi-monthly. Never rounded, and no effective-rate conversion.
2. n as above.
3. A = principal x r / (1 - (1 + r)^-n), computed exactly and rounded half up once. With a zero rate, A = principal / n.
4. Each period: interest = round half up(principal balance x r); principal part = A - interest; new balance = balance - principal part.
5. Last period: principal part = the remaining balance. Its payment may differ from A.

## Due dates (P4, T5)

- Dates use the Asia/Manila calendar. No holiday or weekend shifting. (4)
- On every loan, the first instalment carries one full period of interest, whatever the number of days from the release date to the first due date. (U2)
- A due day past the end of a month falls on the last day of that month.
- **Monthly:** the day of the first due date is kept. 31 Jan, 28 Feb, 31 Mar. A first due date of 28 Feb means day 28.
- **Semi-monthly:** the lender picks two different days. The first due date is one of them. Pairs that can fall on the same date are refused (both days 28 or higher).

## Down payment and fees (P1, T4)

- Principal = loan amount - down payment.
- Each fee has a name and is either a fixed amount or a percent of the principal. Each percent fee is rounded half up on its own.
- Fees are deducted from the money released. They are not added to the principal and earn no interest.
- Money released = principal - fees, and must be above 0.00.
- The down payment is shown on the loan. It is not a payment in the ledger.

## Late penalties (5, P5, U3)

- For an instalment due on D with g grace days, payments dated up to and including D+g are on time.
- On D+g+1 the penalty is charged: round half up(unpaid principal and interest of that instalment at the end of D+g x penalty rate).
- It is charged once per instalment. There is no penalty on a penalty.
- It is judged by payment date, not entry date.
- The instalment shows Overdue from D+1, also during grace.

## Payment allocation (6, T6)

- A payment fills the oldest instalment with anything unpaid first, in this order: penalty, then interest, then principal. Then it moves to the next instalment.
- The loan is recomputed by replaying active payments by payment date, then by entry order. Penalties are derived during the replay, so a backdated payment can remove or reduce one.
- A payment only pays a penalty that has been charged on or before its payment date.

**Refused payments (T7, P8):** zero or negative; dated in the future; dated before the release date; or above the total owed, counting penalties as of the payment date. The only zero-cash entry is a payoff with a 100% discount.

**Refused because of a payoff (U9):** a payoff dated in the future, before the release date or before the latest active payment; and, on a loan with an active payoff, a payment dated before the payoff. See early payoff and discount.

**Excess after a replay (U4).** If a backdated payment leaves a later payment with more money than its instalment needs, the extra goes to the next unpaid instalments. If nothing is left unpaid, the new entry is refused and the later payment must be reversed first. No credit balance is kept.

## Partial and advance payments (8, P6)

- A partial payment is allocated as above. The rest stays owed.
- A payment larger than what is due goes to the next instalments in order. The schedule and its interest do not change.

## Early payoff and discount (7, P7, U5)

- At payoff everything left in the schedule is due, with full interest, plus unpaid penalties, as of the payoff date.
- A payoff is dated like a payment: it may be backdated, but it cannot be dated in the future or before the release date. This includes a zero-cash payoff. (U9)
- A payoff cannot be dated before the latest active payment. The same day is allowed. To use an earlier date, reverse that payment first. (U9)
- On a loan with an active payoff, a payment dated before the payoff is refused. Reverse the payoff first. (U9)
- The lender may enter a discount from 0.00 up to the total owed. A discount needs a reason and is recorded on the loan.
- Payoff is one action: cash = total owed on that date - discount. Cash and discount are saved together.
- The discount reduces interest, then penalty, then principal. For each of the three, it starts at the latest instalment and works backwards.
- The cash fills what remains, oldest instalment first.
- A 100% discount with zero cash is allowed with a reason.
- There is no discount or waiver outside a payoff.

## Reversal and cancel (P8, P9, T8, T9)

**Reversal**

- Payments are never edited or deleted. A reversal with a reason undoes an active payment, and the loan is replayed.
- A reversal cannot be reversed. To put the money back, record a new payment.
- A payment made before a payoff cannot be reversed until the payoff is reversed first.
- Reversing a payoff also voids its discount and returns the loan to Active. A zero-cash payoff is reversed the same way.

**Cancel**

- A wrong loan is cancelled with a reason. It can be cancelled only when it has no active payments, so reverse them first.
- A cancelled loan is final. It owes nothing, accrues nothing and takes no payment.
- A loan is never deleted.

## Statuses (P10, T10)

Instalment status on a given day: take the first line that is true.

| Order | Status | When |
|---|---|---|
| 1 | Paid | Unpaid principal, interest and penalty are all 0.00 |
| 2 | Overdue | Today is after D and anything is unpaid, penalty included |
| 3 | Due today | Today is D |
| 4 | Partial | Part has been paid and the rest is not yet due |
| 5 | Upcoming | Anything else |

Loan status: **Active**, **Fully paid** (nothing is owed) or **Cancelled**.

A Fully paid loan offers no "Record payment" action. To enter a forgotten payment, reverse a payment or the payoff first.

## Worked examples

All figures are in PHP. "->" means rounded half up to the centavo. "..." means the exact value continues.

### E1. Flat, monthly

Inputs: principal PHP 10,000.00; monthly rate 5.00% (500 bp); term 6 months; release 15 Jan 2026; first due 15 Feb 2026 (31 days after release).

- Number of instalments: n = 6.
- Total interest: 10,000.00 x 500 x 6 / 10000 = 3,000.00.
- Principal per instalment: 10,000.00 / 6 = 1,666.666666... -> 1,666.67.
- Interest per instalment: 3,000.00 / 6 = 500.00 -> 500.00.
- Instalment: 1,666.67 + 500.00 = 2,166.67.
- Last principal: 10,000.00 - 5 x 1,666.67 = 1,666.65. Last interest: 3,000.00 - 5 x 500.00 = 500.00. Last instalment: 2,166.65.

| No. | Due date | Principal | Interest | Instalment | Principal balance |
|---|---|---|---|---|---|
| 1 | 15 Feb 2026 | 1,666.67 | 500.00 | 2,166.67 | 8,333.33 |
| 2 | 15 Mar 2026 | 1,666.67 | 500.00 | 2,166.67 | 6,666.66 |
| 3 | 15 Apr 2026 | 1,666.67 | 500.00 | 2,166.67 | 4,999.99 |
| 4 | 15 May 2026 | 1,666.67 | 500.00 | 2,166.67 | 3,333.32 |
| 5 | 15 Jun 2026 | 1,666.67 | 500.00 | 2,166.67 | 1,666.65 |
| 6 | 15 Jul 2026 | 1,666.65 | 500.00 | 2,166.65 | 0.00 |
| Total | | 10,000.00 | 3,000.00 | 13,000.00 | |

Total to pay: 10,000.00 + 3,000.00 = 13,000.00.

### E2. Diminishing, monthly

Inputs: the same as E1, but diminishing balance.

- Period rate r = 500 / 10000 = 0.05. n = 6.
- A = principal x r / (1 - (1 + r)^-n) = 10,000.00 x 0.05 / (1 - 1.05^-6) = 1,970.174681... -> 1,970.17.
- Each period: interest = balance x r, rounded half up; principal = 1,970.17 - interest.
- Last period: principal = the remaining balance 1,876.38; instalment = 1,876.38 + 93.82 = 1,970.20, which differs from A by 0.03.

| No. | Due date | Balance before | Balance x rate (exact) | Interest | Principal | Instalment | Principal balance |
|---|---|---|---|---|---|---|---|
| 1 | 15 Feb 2026 | 10,000.00 | 500.00 | 500.00 | 1,470.17 | 1,970.17 | 8,529.83 |
| 2 | 15 Mar 2026 | 8,529.83 | 426.4915 | 426.49 | 1,543.68 | 1,970.17 | 6,986.15 |
| 3 | 15 Apr 2026 | 6,986.15 | 349.3075 | 349.31 | 1,620.86 | 1,970.17 | 5,365.29 |
| 4 | 15 May 2026 | 5,365.29 | 268.2645 | 268.26 | 1,701.91 | 1,970.17 | 3,663.38 |
| 5 | 15 Jun 2026 | 3,663.38 | 183.169 | 183.17 | 1,787.00 | 1,970.17 | 1,876.38 |
| 6 | 15 Jul 2026 | 1,876.38 | 93.819 | 93.82 | 1,876.38 | 1,970.20 | 0.00 |
| Total | | | | 1,821.05 | 10,000.00 | 11,821.05 | |

Total to pay: 10,000.00 + 1,821.05 = 11,821.05. Flat (E1) charges 3,000.00 - 1,821.05 = 1,178.95 more interest.

### E3. Flat, semi-monthly

Inputs: principal PHP 12,345.67; monthly rate 3.00% (300 bp); term 3 months; due days 15 and 30; release 20 Jan 2026; first due 30 Jan 2026 (10 days after release).

- n = 2 x 3 = 6.
- Total interest (uses the term in months): 12,345.67 x 300 x 3 / 10000 = 1,111.1103 -> 1,111.11. This equals 6 periods at half the monthly rate (1.50%).
- Principal per instalment: 12,345.67 / 6 = 2,057.611666... -> 2,057.61.
- Interest per instalment: 1,111.11 / 6 = 185.185 -> 185.19.
- Instalment: 2,057.61 + 185.19 = 2,242.80.
- Last principal: 12,345.67 - 5 x 2,057.61 = 2,057.62. Last interest: 1,111.11 - 5 x 185.19 = 185.16. Last instalment: 2,242.78.
- February has no day 30, so that due date is 28 Feb 2026. March goes back to day 30. The first instalment carries one full period of interest although only 10 days have passed.

| No. | Due date | Principal | Interest | Instalment | Principal balance |
|---|---|---|---|---|---|
| 1 | 30 Jan 2026 | 2,057.61 | 185.19 | 2,242.80 | 10,288.06 |
| 2 | 15 Feb 2026 | 2,057.61 | 185.19 | 2,242.80 | 8,230.45 |
| 3 | 28 Feb 2026 | 2,057.61 | 185.19 | 2,242.80 | 6,172.84 |
| 4 | 15 Mar 2026 | 2,057.61 | 185.19 | 2,242.80 | 4,115.23 |
| 5 | 30 Mar 2026 | 2,057.61 | 185.19 | 2,242.80 | 2,057.62 |
| 6 | 15 Apr 2026 | 2,057.62 | 185.16 | 2,242.78 | 0.00 |
| Total | | 12,345.67 | 1,111.11 | 13,456.78 | |

### E4. Diminishing, semi-monthly

Inputs: principal PHP 20,000.00; monthly rate 1.25% (125 bp); term 3 months; due days 5 and 20; release 1 Mar 2026; first due 20 Mar 2026 (19 days after release).

- Period rate r = 125 / 20000 = 0.00625 (0.625%). It is exactly half and is not rounded.
- n = 2 x 3 = 6.
- A = 20,000.00 x 0.00625 / (1 - 1.00625^-6) = 3,406.628583... -> 3,406.63.
- Last period: principal = the remaining balance 3,385.46; instalment = 3,385.46 + 21.16 = 3,406.62.

| No. | Due date | Balance before | Balance x rate (exact) | Interest | Principal | Instalment | Principal balance |
|---|---|---|---|---|---|---|---|
| 1 | 20 Mar 2026 | 20,000.00 | 125.00 | 125.00 | 3,281.63 | 3,406.63 | 16,718.37 |
| 2 | 5 Apr 2026 | 16,718.37 | 104.489812... | 104.49 | 3,302.14 | 3,406.63 | 13,416.23 |
| 3 | 20 Apr 2026 | 13,416.23 | 83.851437... | 83.85 | 3,322.78 | 3,406.63 | 10,093.45 |
| 4 | 5 May 2026 | 10,093.45 | 63.084062... | 63.08 | 3,343.55 | 3,406.63 | 6,749.90 |
| 5 | 20 May 2026 | 6,749.90 | 42.186875 | 42.19 | 3,364.44 | 3,406.63 | 3,385.46 |
| 6 | 5 Jun 2026 | 3,385.46 | 21.159125 | 21.16 | 3,385.46 | 3,406.62 | 0.00 |
| Total | | | | 439.77 | 20,000.00 | 20,439.77 | |

Total to pay: 20,000.00 + 439.77 = 20,439.77.

### E5. Down payment and fees

Inputs: loan amount PHP 25,333.00; down payment PHP 5,000.00; fees "Processing fee" 2.50% of principal and "Document fee" fixed PHP 150.00; flat 2.00% a month; 6 months, monthly; release 10 Apr 2026; first due 10 May 2026.

- Principal: 25,333.00 - 5,000.00 = 20,333.00.
- Processing fee: 20,333.00 x 2.50% = 508.325 -> 508.33.
- Document fee: 150.00.
- Total fees: 508.33 + 150.00 = 658.33. This is below the principal.
- Money released to the borrower: 20,333.00 - 658.33 = 19,674.67.
- Total interest is on the principal, not on the released money: 20,333.00 x 200 x 6 / 10000 = 2,439.96.
- Principal per instalment: 20,333.00 / 6 = 3,388.833333... -> 3,388.83; last 3,388.85. Interest per instalment: 2,439.96 / 6 = 406.66 -> 406.66; last 406.66.
- The down payment of 5,000.00 is shown on the loan. It is not a payment in the ledger. Total owed at release is 22,772.96.

| No. | Due date | Principal | Interest | Instalment | Principal balance |
|---|---|---|---|---|---|
| 1 | 10 May 2026 | 3,388.83 | 406.66 | 3,795.49 | 16,944.17 |
| 2 | 10 Jun 2026 | 3,388.83 | 406.66 | 3,795.49 | 13,555.34 |
| 3 | 10 Jul 2026 | 3,388.83 | 406.66 | 3,795.49 | 10,166.51 |
| 4 | 10 Aug 2026 | 3,388.83 | 406.66 | 3,795.49 | 6,777.68 |
| 5 | 10 Sep 2026 | 3,388.83 | 406.66 | 3,795.49 | 3,388.85 |
| 6 | 10 Oct 2026 | 3,388.85 | 406.66 | 3,795.51 | 0.00 |
| Total | | 20,333.00 | 2,439.96 | 22,772.96 | |

### E6. Late penalty

Loan: the E1 schedule, penalty 5.00% (500 bp), grace 3 days. Instalment 1 is 2,166.67 (principal 1,666.67, interest 500.00), due D = 15 Feb 2026. Last on-time date D+3 = 18 Feb 2026. Penalty date D+4 = 19 Feb 2026.

Each case below starts from the loan with no payments.

**Case A: paid in full on the last grace day.** 2,166.67 dated 18 Feb 2026 pays instalment 1. No penalty, and instalment 1 is Paid. Without that payment on record it would show Overdue from 16 Feb 2026.

**Case B: nothing paid.** On 19 Feb 2026: penalty = 2,166.67 x 5.00% = 108.3335 -> 108.33. Instalment 1 then owes 2,166.67 + 108.33 = 2,275.00.

**Case C: part paid during grace.** 1,000.00 dated 18 Feb 2026.

| Instalment | Penalty | Interest | Principal | Total |
|---|---|---|---|---|
| 1 | 0.00 | 500.00 | 500.00 | 1,000.00 |
| Total | 0.00 | 500.00 | 500.00 | 1,000.00 |

- Unpaid at the end of 18 Feb 2026: principal 1,166.67, interest 0.00.
- Penalty on 19 Feb 2026: 1,166.67 x 5.00% = 58.3335 -> 58.33.
- Owed on instalment 1: 1,166.67 + 0.00 + 58.33 = 1,225.00.
- On 10 Mar 2026, with nothing more paid, the penalty is still 58.33. It is charged once, and no penalty is charged on it.

Then 1,225.00 dated 19 Feb 2026 clears instalment 1, penalty first:

| Instalment | Penalty | Interest | Principal | Total |
|---|---|---|---|---|
| 1 | 58.33 | 0.00 | 1,166.67 | 1,225.00 |
| Total | 58.33 | 0.00 | 1,166.67 | 1,225.00 |

With grace 0, the last on-time date would be 15 Feb 2026 and the penalty date 16 Feb 2026.

### E7. Partial payment, then advance payment across instalments

Loan: the E1 schedule, penalty 5.00%, grace 3 days. Total owed at the start: 13,000.00.

**Payment 1:** 1,000.00 dated 10 Feb 2026, before the due date.

| Instalment | Penalty | Interest | Principal | Total |
|---|---|---|---|---|
| 1 | 0.00 | 500.00 | 500.00 | 1,000.00 |
| Total | 0.00 | 500.00 | 500.00 | 1,000.00 |

Instalment 1 is now Partial, with 1,166.67 unpaid. Total owed: 13,000.00 - 1,000.00 = 12,000.00.

**Payment 2:** 5,000.00 dated 15 Feb 2026.

| Instalment | Penalty | Interest | Principal | Total |
|---|---|---|---|---|
| 1 | 0.00 | 0.00 | 1,166.67 | 1,166.67 |
| 2 | 0.00 | 500.00 | 1,666.67 | 2,166.67 |
| 3 | 0.00 | 500.00 | 1,166.66 | 1,666.66 |
| Total | 0.00 | 1,000.00 | 4,000.00 | 5,000.00 |

State on 15 Feb 2026:

| No. | Due date | Unpaid penalty | Unpaid interest | Unpaid principal | Unpaid total | Status |
|---|---|---|---|---|---|---|
| 1 | 15 Feb 2026 | 0.00 | 0.00 | 0.00 | 0.00 | Paid |
| 2 | 15 Mar 2026 | 0.00 | 0.00 | 0.00 | 0.00 | Paid |
| 3 | 15 Apr 2026 | 0.00 | 0.00 | 500.01 | 500.01 | Partial |
| 4 | 15 May 2026 | 0.00 | 500.00 | 1,666.67 | 2,166.67 | Upcoming |
| 5 | 15 Jun 2026 | 0.00 | 500.00 | 1,666.67 | 2,166.67 | Upcoming |
| 6 | 15 Jul 2026 | 0.00 | 500.00 | 1,666.65 | 2,166.65 | Upcoming |
| Total owed | | 0.00 | 1,500.00 | 5,500.00 | 7,000.00 | |

- Total owed: 13,000.00 - 1,000.00 - 5,000.00 = 7,000.00.
- Principal and interest of every instalment in the schedule are unchanged. No interest is taken off for paying early.
- Instalment 3 is Partial. If its 500.01 is still unpaid at the end of 18 Apr 2026, the penalty is 500.01 x 5.00% = 25.0005 -> 25.00.

### E8. Early payoff with discount

Loan: the E1 schedule, penalty 5.00%, grace 3 days. Instalment 1 (2,166.67) was paid on 15 Feb 2026. Instalment 2 (due 15 Mar 2026) was not paid, so a penalty was charged on 19 Mar 2026. Payoff date: 25 Mar 2026.

State just before the payoff:

| No. | Due date | Unpaid penalty | Unpaid interest | Unpaid principal | Unpaid total | Status |
|---|---|---|---|---|---|---|
| 1 | 15 Feb 2026 | 0.00 | 0.00 | 0.00 | 0.00 | Paid |
| 2 | 15 Mar 2026 | 108.33 | 500.00 | 1,666.67 | 2,275.00 | Overdue |
| 3 | 15 Apr 2026 | 0.00 | 500.00 | 1,666.67 | 2,166.67 | Upcoming |
| 4 | 15 May 2026 | 0.00 | 500.00 | 1,666.67 | 2,166.67 | Upcoming |
| 5 | 15 Jun 2026 | 0.00 | 500.00 | 1,666.67 | 2,166.67 | Upcoming |
| 6 | 15 Jul 2026 | 0.00 | 500.00 | 1,666.65 | 2,166.65 | Upcoming |
| Total owed | | 108.33 | 2,500.00 | 8,333.33 | 10,941.66 | |

- Penalty on instalment 2: 2,166.67 x 5.00% = 108.3335 -> 108.33.
- Total owed (all future interest included): 13,000.00 - 2,166.67 + 108.33 = 10,941.66.

**Case A: discount 2,000.00** (reason: "early payoff"). Cash = 10,941.66 - 2,000.00 = 8,941.66. The discount fits inside the unpaid interest (2,500.00), so only interest is reduced, latest instalment first.

Discount:

| Instalment | Interest discounted | Penalty discounted | Principal discounted | Total |
|---|---|---|---|---|
| 6 | 500.00 | 0.00 | 0.00 | 500.00 |
| 5 | 500.00 | 0.00 | 0.00 | 500.00 |
| 4 | 500.00 | 0.00 | 0.00 | 500.00 |
| 3 | 500.00 | 0.00 | 0.00 | 500.00 |
| Total | 2,000.00 | 0.00 | 0.00 | 2,000.00 |

Cash, oldest instalment first:

| Instalment | Penalty | Interest | Principal | Total |
|---|---|---|---|---|
| 2 | 108.33 | 500.00 | 1,666.67 | 2,275.00 |
| 3 | 0.00 | 0.00 | 1,666.67 | 1,666.67 |
| 4 | 0.00 | 0.00 | 1,666.67 | 1,666.67 |
| 5 | 0.00 | 0.00 | 1,666.67 | 1,666.67 |
| 6 | 0.00 | 0.00 | 1,666.65 | 1,666.65 |
| Total | 108.33 | 500.00 | 8,333.33 | 8,941.66 |

**Case B: discount 2,700.00.** Cash = 10,941.66 - 2,700.00 = 8,241.66. The discount takes all unpaid interest (2,500.00), then the penalty (108.33), then principal: 2,700.00 - 2,500.00 - 108.33 = 91.67.

Discount:

| Instalment | Interest discounted | Penalty discounted | Principal discounted | Total |
|---|---|---|---|---|
| 6 | 500.00 | 0.00 | 91.67 | 591.67 |
| 5 | 500.00 | 0.00 | 0.00 | 500.00 |
| 4 | 500.00 | 0.00 | 0.00 | 500.00 |
| 3 | 500.00 | 0.00 | 0.00 | 500.00 |
| 2 | 500.00 | 108.33 | 0.00 | 608.33 |
| Total | 2,500.00 | 108.33 | 91.67 | 2,700.00 |

Cash, oldest instalment first:

| Instalment | Penalty | Interest | Principal | Total |
|---|---|---|---|---|
| 2 | 0.00 | 0.00 | 1,666.67 | 1,666.67 |
| 3 | 0.00 | 0.00 | 1,666.67 | 1,666.67 |
| 4 | 0.00 | 0.00 | 1,666.67 | 1,666.67 |
| 5 | 0.00 | 0.00 | 1,666.67 | 1,666.67 |
| 6 | 0.00 | 0.00 | 1,574.98 | 1,574.98 |
| Total | 0.00 | 0.00 | 8,241.66 | 8,241.66 |

**Case C: discount 10,941.66** (100%, reason required). Cash = 10,941.66 - 10,941.66 = 0.00.

| Instalment | Interest discounted | Penalty discounted | Principal discounted | Total |
|---|---|---|---|---|
| 6 | 500.00 | 0.00 | 1,666.65 | 2,166.65 |
| 5 | 500.00 | 0.00 | 1,666.67 | 2,166.67 |
| 4 | 500.00 | 0.00 | 1,666.67 | 2,166.67 |
| 3 | 500.00 | 0.00 | 1,666.67 | 2,166.67 |
| 2 | 500.00 | 108.33 | 1,666.67 | 2,275.00 |
| Total | 2,500.00 | 108.33 | 8,333.33 | 10,941.66 |

In all three cases every instalment is Paid, total owed is 0.00 and the loan is Fully paid. The schedule itself is not rewritten.

### E9. Backdated payment, then its reversal

Loan: the E1 schedule, penalty 5.00%, grace 3 days.

**Step 1.** No payment was made for instalment 1, so a penalty of 108.33 was charged on 19 Feb 2026. The lender records payment X: 2,275.00 dated 1 Mar 2026.

| Instalment | Penalty | Interest | Principal | Total |
|---|---|---|---|---|
| 1 | 108.33 | 500.00 | 1,666.67 | 2,275.00 |
| Total | 108.33 | 500.00 | 1,666.67 | 2,275.00 |

Total owed: 13,000.00 + 108.33 - 2,275.00 = 10,833.33.

**Step 2.** On 3 Mar 2026 the lender records payment Y, backdated: 2,166.67 dated 16 Feb 2026. The loan is replayed by payment date, so Y comes first. Instalment 1 is paid inside grace and its penalty disappears.

Payment Y:

| Instalment | Penalty | Interest | Principal | Total |
|---|---|---|---|---|
| 1 | 0.00 | 500.00 | 1,666.67 | 2,166.67 |
| Total | 0.00 | 500.00 | 1,666.67 | 2,166.67 |

Payment X, replayed (the 108.33 that paid the penalty now moves on):

| Instalment | Penalty | Interest | Principal | Total |
|---|---|---|---|---|
| 2 | 0.00 | 500.00 | 1,666.67 | 2,166.67 |
| 3 | 0.00 | 108.33 | 0.00 | 108.33 |
| Total | 0.00 | 608.33 | 1,666.67 | 2,275.00 |

State on 3 Mar 2026:

| No. | Due date | Unpaid penalty | Unpaid interest | Unpaid principal | Unpaid total | Status |
|---|---|---|---|---|---|---|
| 1 | 15 Feb 2026 | 0.00 | 0.00 | 0.00 | 0.00 | Paid |
| 2 | 15 Mar 2026 | 0.00 | 0.00 | 0.00 | 0.00 | Paid |
| 3 | 15 Apr 2026 | 0.00 | 391.67 | 1,666.67 | 2,058.34 | Partial |
| 4 | 15 May 2026 | 0.00 | 500.00 | 1,666.67 | 2,166.67 | Upcoming |
| 5 | 15 Jun 2026 | 0.00 | 500.00 | 1,666.67 | 2,166.67 | Upcoming |
| 6 | 15 Jul 2026 | 0.00 | 500.00 | 1,666.65 | 2,166.65 | Upcoming |
| Total owed | | 0.00 | 1,891.67 | 6,666.66 | 8,558.33 | |

Total owed: 13,000.00 - 2,166.67 - 2,275.00 = 8,558.33.

**Step 3.** The lender reverses Y (reason: "entered on the wrong loan"). The replay uses X alone. The penalty of 108.33 is back and X is allocated as in step 1.

State on 3 Mar 2026:

| No. | Due date | Unpaid penalty | Unpaid interest | Unpaid principal | Unpaid total | Status |
|---|---|---|---|---|---|---|
| 1 | 15 Feb 2026 | 0.00 | 0.00 | 0.00 | 0.00 | Paid |
| 2 | 15 Mar 2026 | 0.00 | 500.00 | 1,666.67 | 2,166.67 | Upcoming |
| 3 | 15 Apr 2026 | 0.00 | 500.00 | 1,666.67 | 2,166.67 | Upcoming |
| 4 | 15 May 2026 | 0.00 | 500.00 | 1,666.67 | 2,166.67 | Upcoming |
| 5 | 15 Jun 2026 | 0.00 | 500.00 | 1,666.67 | 2,166.67 | Upcoming |
| 6 | 15 Jul 2026 | 0.00 | 500.00 | 1,666.65 | 2,166.65 | Upcoming |
| Total owed | | 0.00 | 2,500.00 | 8,333.33 | 10,833.33 | |

Total owed: 10,833.33, the same as after step 1. Both Y and its reversal stay in the history.

**Refused variant.** Suppose X had instead paid everything: 13,000.00 + 108.33 = 13,108.33. Entering Y would remove the penalty, so only 13,000.00 - 2,166.67 = 10,833.33 would be left for X, and 13,108.33 - 10,833.33 = 2,275.00 would have no instalment to go to. Y is refused. X must be reversed first. No credit balance is kept.

### E10. Rounding remainder, month-end due days, refused schedule

**Remainders (flat, monthly).** Principal PHP 1,000.70; monthly rate 1.00%; 6 months; release 10 Jan 2026; first due 31 Jan 2026.

- Total interest: 1,000.70 x 100 x 6 / 10000 = 60.042 -> 60.04.
- Principal per instalment: 1,000.70 / 6 = 166.783333... -> 166.78; last 1,000.70 - 5 x 166.78 = 166.80 (the last one takes more).
- Interest per instalment: 60.04 / 6 = 10.006666... -> 10.01; last 60.04 - 5 x 10.01 = 9.99 (the last one takes less).

| No. | Due date | Principal | Interest | Instalment | Principal balance |
|---|---|---|---|---|---|
| 1 | 31 Jan 2026 | 166.78 | 10.01 | 176.79 | 833.92 |
| 2 | 28 Feb 2026 | 166.78 | 10.01 | 176.79 | 667.14 |
| 3 | 31 Mar 2026 | 166.78 | 10.01 | 176.79 | 500.36 |
| 4 | 30 Apr 2026 | 166.78 | 10.01 | 176.79 | 333.58 |
| 5 | 31 May 2026 | 166.78 | 10.01 | 176.79 | 166.80 |
| 6 | 30 Jun 2026 | 166.80 | 9.99 | 176.79 | 0.00 |
| Total | | 1,000.70 | 60.04 | 1,060.74 | |

**Zero rate (both methods give the same).** Principal PHP 1,000.00; 3 months. A = 1,000.00 / 3 = 333.333333... -> 333.33. Interest 0.00 each. Principal: 333.33 + 333.33 + 333.34 = 1,000.00.

**Month-end due days.**

| Case | Due dates |
|---|---|
| Monthly, first due 31 Jan 2026 | 31 Jan 2026, 28 Feb 2026, 31 Mar 2026, 30 Apr 2026 |
| Monthly, first due 31 Jan 2024 (leap year, dates only) | 31 Jan 2024, 29 Feb 2024, 31 Mar 2024 |
| Monthly, first due 28 Feb 2026 (the day is 28) | 28 Feb 2026, 28 Mar 2026, 28 Apr 2026 |
| Semi-monthly, days 15 and 31, first due 31 Jan 2026 | 31 Jan 2026, 15 Feb 2026, 28 Feb 2026, 15 Mar 2026, 31 Mar 2026 |

Refused day pairs: 15 and 15 (same day); 28 and 30, or 30 and 31 (both 28 or higher, so they can fall on the same date).

**Refused schedule.** Principal PHP 100.00; flat 0.01% a month; 60 months, semi-monthly (n = 120).

- Total interest: 100.00 x 1 x 60 / 10000 = 0.60.
- Interest per instalment: 0.60 / 120 = 0.005 -> 0.01.
- Last interest: 0.60 - 119 x 0.01 = -0.59. A negative interest part is refused, so this loan cannot be saved.

## Open questions

None of these changes a figure above. Nothing here has been filled in.

1. Lender settings (answered 2026-12-30): default interest method, monthly rate, penalty percent, grace days and named fees. There are no defaults before the lender first saves. They prefill a new loan and stay editable there. See data-model.md.
2. Borrower and lender edits (answered 2026-12-29): a lender edits its own borrowers and the Admin edits lenders; changes are logged and nothing is removed. A borrower can change only their own password, and sign out.
3. Sign-in (answered 2026-12-29): borrowers use lender code, email and password, with a separate login per lender; lenders and the Admin use email and password with the code blank. New accounts get a temporary password. See data-model.md.
4. Admin totals (answered 2026-12-29): "principal outstanding" is unpaid principal of Active loans; "overdue amount" is unpaid principal, interest and penalties of Overdue instalments.
5. Clamped first due date (answered 2026-12-30): accepted. With days 15 and 31, a first due date of 28 Feb stands for day 31, and the next is 15 Mar.
6. Loan amount before the down payment (answered 2026-12-29): at most PHP 10,000,000.00.
7. Fees (answered 2026-12-29): each fee is above 0.00; a percent fee is 0.01% to 100.00%; all fees together stay below the principal.
8. Cancelled loans (answered 2026-12-30): a cancelled loan owes nothing. It gets no penalties, is never overdue, is left out of all admin totals, and its instalments have no status.
9. Are existing loans to be imported?
10. Which legal duties apply (disclosure, rate and penalty limits, data privacy)? Unchecked.
11. App name, branding and borrower-facing wording.

## Where each rule is covered

| Spec rule | Section |
|---|---|
| 1, 2, 8 | Scope; Roles and actions |
| 3 | Loan inputs; Flat; Diminishing |
| 4 | Loan inputs; Due dates |
| 5 | Loan inputs; Late penalties |
| 6 | Payment allocation |
| 7 | Early payoff and discount |
| U1, U2 | Loan inputs and limits |
| U3 | Late penalties |
| U4 | Payment allocation |
| U5 | Early payoff and discount |
| U6, U7, U8 | Roles and actions |
| U9 | Payment allocation; Early payoff and discount |
| P1 | Down payment and fees |
| P2 | Money and rounding |
| P3 | Loan inputs; Flat |
| P4 | Due dates |
| P5 | Late penalties |
| P6 | Partial and advance payments |
| P7 | Early payoff and discount |
| P8 | Payment allocation; Reversal and cancel |
| P9 | Loan inputs; Reversal and cancel |
| P10 | Statuses |
| T1 | Flat interest |
| T2 | Diminishing balance |
| T3 | Flat; Diminishing; Loan inputs |
| T4 | Down payment and fees |
| T5 | Due dates |
| T6, T7 | Payment allocation |
| T8, T9 | Reversal and cancel |
| T10 | Statuses |
| T11 | Glossary |
