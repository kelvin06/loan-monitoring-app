// Invented loans in states taken from the worked examples of docs/loan-rules.md, dated relative to
// today so that each state holds on any day the seed is run. The schedules are typed from the sheet
// (E1, E2, E5), not computed. Amounts in centavos.

const DAY = 86_400_000
const utc = (date) => Date.parse(`${date}T00:00:00Z`)
const addDays = (date, days) => new Date(utc(date) + days * DAY).toISOString().slice(0, 10)

/** The Asia/Manila day of a time in Unix seconds. */
export const manilaToday = (seconds) => new Date((seconds + 8 * 3600) * 1000).toISOString().slice(0, 10)

/** The same day `months` later, or that month's last day. */
function addMonths(date, months) {
  const [year, month, day] = date.split('-').map(Number)
  const last = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate()
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, last))).toISOString().slice(0, 10)
}

const six = (value, last) => [value, value, value, value, value, last]

const E1 = {
  loanAmount: 1_000_000,
  downPayment: 0,
  rateBp: 500,
  method: 'flat',
  principals: six(166_667, 166_665),
  interests: six(50_000, 50_000),
  fees: [],
}
const E2 = {
  ...E1,
  method: 'diminishing',
  principals: [147_017, 154_368, 162_086, 170_191, 178_700, 187_638],
  interests: [50_000, 42_649, 34_931, 26_826, 18_317, 9_382],
}
const E5 = {
  loanAmount: 2_533_300,
  downPayment: 500_000,
  rateBp: 200,
  method: 'flat',
  principals: six(338_883, 338_885),
  interests: six(40_666, 40_666),
  fees: [
    { name: 'Processing fee', kind: 'percent', percentBp: 250, amount: 50_833 },
    { name: 'Document fee', kind: 'fixed', percentBp: null, amount: 15_000 },
  ],
}

/** The seeded loans as they are stored, for the day `today` (YYYY-MM-DD, Asia/Manila). */
export function seedLoans(today) {
  // With a first due date 40 days ago, instalments 1 and 2 are past their grace days and 3 is not due.
  const past = addDays(today, -40)

  function loan(lender, borrower, key, sheet, firstDue, releaseDate, entries = []) {
    return {
      lender,
      borrower,
      key: `seed-loan-${key}`,
      ...sheet,
      releaseDate,
      penaltyBp: 500,
      graceDays: 3,
      instalments: sheet.principals.map((principal, i) => ({
        number: i + 1,
        dueDate: addMonths(firstDue, i),
        principal,
        interest: sheet.interests[i],
      })),
      entries: entries.map((entry, i) => ({ discount: 0, cash: 0, reason: null, targetSeq: null, seq: i + 1, ...entry })),
    }
  }
  const old = (key, borrower, entries) =>
    loan('DEMA23', borrower, key, E1, past, addDays(past, -30), entries)
  const onTime = { type: 'payment', date: past, cash: 216_667 }

  return [
    // E7: partial, then an advance payment. Instalments 1 and 2 are paid and 3 is Partial. A payment
    // entered by mistake is reversed, which leaves those figures as they were.
    old('partial', 'Ana', [
      { type: 'payment', date: addDays(past, -5), cash: 100_000 },
      { type: 'payment', date: past, cash: 500_000 },
      { type: 'payment', date: past, cash: 100_000 },
      { type: 'reversal', date: today, targetSeq: 3, reason: 'entered on the wrong loan' },
    ]),
    // E8 before the payoff: instalment 2 is Overdue with its penalty.
    old('late', 'Ben', [onTime]),
    // E8 case A: paid off with a discount.
    old('paid', 'Cora', [
      onTime,
      { type: 'payoff', date: today, cash: 894_166, discount: 200_000, reason: 'early payoff' },
    ]),
    old('cancelled', 'Ana', [{ type: 'cancel', date: today, reason: 'entered twice' }]),
    // E2, one day late: Overdue inside the grace days, with no penalty yet.
    loan('DEMA23', 'Ben', 'grace', E2, addDays(today, -1), addDays(today, -20)),
    // E5 with nothing paid, at a lender the seed suspends afterwards.
    loan('SHUT23', 'Ana', 'fees', E5, past, addDays(past, -30)),
  ]
}

const sql = (value) => (value === null ? 'NULL' : typeof value === 'number' ? String(value) : `'${value}'`)
const row = (...values) => values.map(sql).join(', ')

/**
 * SQL for one lender's seeded loans, in one transaction. The lender, its login and its borrowers
 * (request key `seed-CODE-FirstName`) must exist and the lender must be active.
 */
export function seedLoanStatements(today, code) {
  const lender = `(SELECT id FROM lenders WHERE code = '${code}')`
  const account = `(SELECT id FROM accounts WHERE role = 'lender' AND lender_id = ${lender})`

  return seedLoans(today)
    .filter((loan) => loan.lender === code)
    .flatMap((loan) => {
      const id = `(SELECT id FROM loans WHERE lender_id = ${lender} AND request_key = '${loan.key}')`
      const borrower = `(SELECT id FROM borrowers WHERE lender_id = ${lender} AND request_key = 'seed-${code}-${loan.borrower}')`
      const principal = loan.loanAmount - loan.downPayment
      const target = ({ targetSeq }) =>
        targetSeq === null ? 'NULL' : `(SELECT id FROM loan_events WHERE loan_id = ${id} AND seq = ${targetSeq})`
      const feeTotal = loan.fees.reduce((total, fee) => total + fee.amount, 0)
      return [
        `INSERT INTO loans (lender_id, borrower_id, request_key, loan_amount_centavos, down_payment_centavos,
           principal_centavos, fee_count, fee_total_centavos, money_released_centavos, rate_bp, term_months, method,
           schedule_type, instalment_count, release_date, first_due_date, penalty_bp, grace_days, created_by)
         VALUES (${lender}, ${borrower}, ${row(loan.key, loan.loanAmount, loan.downPayment, principal, loan.fees.length, feeTotal, principal - feeTotal, loan.rateBp, 6, loan.method, 'monthly', 6, loan.releaseDate, loan.instalments[0].dueDate, loan.penaltyBp, loan.graceDays)}, ${account})`,
        ...loan.fees.map(
          (fee, i) =>
            `INSERT INTO loan_fees (lender_id, loan_id, position, name, kind, percent_bp, amount_centavos)
             VALUES (${lender}, ${id}, ${row(i + 1, fee.name, fee.kind, fee.percentBp, fee.amount)})`,
        ),
        ...loan.instalments.map(
          (part) =>
            `INSERT INTO instalments (lender_id, loan_id, number, due_date, principal_centavos, interest_centavos)
             VALUES (${lender}, ${id}, ${row(part.number, part.dueDate, part.principal, part.interest)})`,
        ),
        `INSERT INTO loan_seals (loan_id, lender_id) VALUES (${id}, ${lender})`,
        ...loan.entries.map(
          (entry) =>
            `INSERT INTO loan_events (lender_id, loan_id, seq, type, event_date, cash_centavos, discount_centavos,
               reason, request_key, target_event_id, created_by)
             VALUES (${lender}, ${id}, ${row(entry.seq, entry.type, entry.date, entry.cash, entry.discount, entry.reason, `${loan.key}-${entry.seq}`)}, ${target(entry)}, ${account})`,
        ),
      ]
    })
}
