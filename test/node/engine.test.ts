// The calculation engine against docs/loan-rules.md. Every expected figure is typed from the sheet;
// no generator script is involved and nothing reads the clock.
import { describe, expect, it } from 'vitest'
import { seedLoans } from '../../scripts/seed-loans.mjs'
import { addDays, dateOfDay, dayNumber, manilaDate, parseDate } from '../../src/worker/engine/dates'
import { checkCancel, checkPayment, checkPayoff, checkReversal } from '../../src/worker/engine/entries'
import { InconsistentLoan } from '../../src/worker/engine/refusal'
import { replayLoan, type LoanEntry, type LoanReplay, type LoanState } from '../../src/worker/engine/replay'
import { planLoan, type LoanPlan, type LoanTerms } from '../../src/worker/engine/schedule'
import { lenderTotals } from '../../src/worker/engine/totals'

/** A figure as the sheet writes it ('10,000.00') in centavos. */
const c = (figure: string) => Number(figure.replace(/[,.]/g, ''))

const TODAY = '2026-12-30'

const E1: LoanTerms = {
  loanAmount: c('10,000.00'),
  downPayment: 0,
  rateBp: 500,
  termMonths: 6,
  method: 'flat',
  scheduleType: 'monthly',
  releaseDate: '2026-01-15',
  firstDueDate: '2026-02-15',
  penaltyBp: 500,
  graceDays: 3,
  fees: [],
}

function planOf(terms: Partial<LoanTerms>, asOf = TODAY): LoanPlan {
  const result = planLoan({ ...E1, ...terms }, asOf)
  if (!result.ok) throw new Error(result.code)
  return result.plan
}

const codeOf = (terms: Partial<LoanTerms>, asOf = TODAY) => {
  const result = planLoan({ ...E1, ...terms }, asOf)
  return result.ok ? 'ok' : result.code
}

/** [due date, principal, interest, instalment, balance] rows as the sheet writes them. */
function expectSchedule(plan: LoanPlan, rows: [string, string, string, string, string][]) {
  expect(plan.instalments.map((i) => [i.number, i.dueDate, i.principal, i.interest, i.total, i.balance])).toEqual(
    rows.map(([date, principal, interest, total, balance], n) => [
      n + 1,
      date,
      c(principal),
      c(interest),
      c(total),
      c(balance),
    ]),
  )
}

/** The saved form of a loan with the given entries, in entry order. */
function saved(terms: Partial<LoanTerms> = {}, entries: Partial<LoanEntry>[] = []): LoanState {
  const all = { ...E1, ...terms }
  const plan = planOf(terms)
  return {
    principal: plan.principal,
    instalmentCount: plan.instalmentCount,
    releaseDate: all.releaseDate,
    penaltyBp: all.penaltyBp,
    graceDays: all.graceDays,
    instalments: plan.instalments,
    entries: entries.map((entry, i) => ({
      id: i + 1,
      seq: i + 1,
      type: 'payment',
      date: '2026-02-10',
      cash: 0,
      discount: 0,
      targetId: null,
      ...entry,
    })),
  }
}

const pay = (date: string, amount: string): Partial<LoanEntry> => ({ date, cash: c(amount) })
const reverse = (date: string, targetId: number): Partial<LoanEntry> => ({ type: 'reversal', date, targetId })
const payoff = (date: string, cash: string, discount: string): Partial<LoanEntry> => ({
  type: 'payoff',
  date,
  cash: c(cash),
  discount: c(discount),
})

/** [instalment, penalty, interest, principal] rows of an allocation table. */
type Rows = [number, string, string, string][]
const shares = (rows: Rows) =>
  rows.map(([number, penalty, interest, principal]) => ({
    number,
    penalty: c(penalty),
    interest: c(interest),
    principal: c(principal),
  }))

/** [unpaid penalty, unpaid interest, unpaid principal, unpaid total, status] per instalment. */
function expectState(loan: LoanReplay, rows: [string, string, string, string, string][]) {
  expect(
    loan.instalments.map((i) => [i.unpaidPenalty, i.unpaidInterest, i.unpaidPrincipal, i.unpaid, i.status]),
  ).toEqual(
    rows.map(([penalty, interest, principal, total, status]) => [
      c(penalty),
      c(interest),
      c(principal),
      c(total),
      status,
    ]),
  )
}

describe('schedules of the worked examples', () => {
  it('E1: flat, monthly', () => {
    const plan = planOf({})
    expectSchedule(plan, [
      ['2026-02-15', '1,666.67', '500.00', '2,166.67', '8,333.33'],
      ['2026-03-15', '1,666.67', '500.00', '2,166.67', '6,666.66'],
      ['2026-04-15', '1,666.67', '500.00', '2,166.67', '4,999.99'],
      ['2026-05-15', '1,666.67', '500.00', '2,166.67', '3,333.32'],
      ['2026-06-15', '1,666.67', '500.00', '2,166.67', '1,666.65'],
      ['2026-07-15', '1,666.65', '500.00', '2,166.65', '0.00'],
    ])
    expect(plan.totalInterest).toBe(c('3,000.00'))
    expect(replayLoan(saved(), '2026-01-15').totalOwed).toBe(c('13,000.00'))
  })

  it('E2: diminishing, monthly', () => {
    const plan = planOf({ method: 'diminishing' })
    expectSchedule(plan, [
      ['2026-02-15', '1,470.17', '500.00', '1,970.17', '8,529.83'],
      ['2026-03-15', '1,543.68', '426.49', '1,970.17', '6,986.15'],
      ['2026-04-15', '1,620.86', '349.31', '1,970.17', '5,365.29'],
      ['2026-05-15', '1,701.91', '268.26', '1,970.17', '3,663.38'],
      ['2026-06-15', '1,787.00', '183.17', '1,970.17', '1,876.38'],
      ['2026-07-15', '1,876.38', '93.82', '1,970.20', '0.00'],
    ])
    expect(plan.totalInterest).toBe(c('1,821.05'))
  })

  it('E3: flat, semi-monthly', () => {
    const terms: Partial<LoanTerms> = {
      loanAmount: c('12,345.67'),
      rateBp: 300,
      termMonths: 3,
      scheduleType: 'semi_monthly',
      dueDays: [15, 30],
      releaseDate: '2026-01-20',
      firstDueDate: '2026-01-30',
    }
    const plan = planOf(terms)
    expectSchedule(plan, [
      ['2026-01-30', '2,057.61', '185.19', '2,242.80', '10,288.06'],
      ['2026-02-15', '2,057.61', '185.19', '2,242.80', '8,230.45'],
      ['2026-02-28', '2,057.61', '185.19', '2,242.80', '6,172.84'],
      ['2026-03-15', '2,057.61', '185.19', '2,242.80', '4,115.23'],
      ['2026-03-30', '2,057.61', '185.19', '2,242.80', '2,057.62'],
      ['2026-04-15', '2,057.62', '185.16', '2,242.78', '0.00'],
    ])
    expect(plan.totalInterest).toBe(c('1,111.11'))
    // The two days in either order.
    expect(planOf({ ...terms, dueDays: [30, 15] })).toEqual(plan)
  })

  it('E4: diminishing, semi-monthly', () => {
    const plan = planOf({
      loanAmount: c('20,000.00'),
      rateBp: 125,
      termMonths: 3,
      method: 'diminishing',
      scheduleType: 'semi_monthly',
      dueDays: [5, 20],
      releaseDate: '2026-03-01',
      firstDueDate: '2026-03-20',
    })
    expectSchedule(plan, [
      ['2026-03-20', '3,281.63', '125.00', '3,406.63', '16,718.37'],
      ['2026-04-05', '3,302.14', '104.49', '3,406.63', '13,416.23'],
      ['2026-04-20', '3,322.78', '83.85', '3,406.63', '10,093.45'],
      ['2026-05-05', '3,343.55', '63.08', '3,406.63', '6,749.90'],
      ['2026-05-20', '3,364.44', '42.19', '3,406.63', '3,385.46'],
      ['2026-06-05', '3,385.46', '21.16', '3,406.62', '0.00'],
    ])
    expect(plan.totalInterest).toBe(c('439.77'))
  })

  it('E5: down payment and fees', () => {
    const plan = planOf({
      loanAmount: c('25,333.00'),
      downPayment: c('5,000.00'),
      rateBp: 200,
      releaseDate: '2026-04-10',
      firstDueDate: '2026-05-10',
      fees: [
        { name: 'Processing fee', kind: 'percent', percentBp: 250 },
        { name: 'Document fee', kind: 'fixed', amount: c('150.00') },
      ],
    })
    expect(plan.principal).toBe(c('20,333.00'))
    expect(plan.fees.map((fee) => fee.amount)).toEqual([c('508.33'), c('150.00')])
    expect([plan.feeTotal, plan.moneyReleased]).toEqual([c('658.33'), c('19,674.67')])
    expectSchedule(plan, [
      ['2026-05-10', '3,388.83', '406.66', '3,795.49', '16,944.17'],
      ['2026-06-10', '3,388.83', '406.66', '3,795.49', '13,555.34'],
      ['2026-07-10', '3,388.83', '406.66', '3,795.49', '10,166.51'],
      ['2026-08-10', '3,388.83', '406.66', '3,795.49', '6,777.68'],
      ['2026-09-10', '3,388.83', '406.66', '3,795.49', '3,388.85'],
      ['2026-10-10', '3,388.85', '406.66', '3,795.51', '0.00'],
    ])
    expect(plan.totalInterest).toBe(c('2,439.96'))
  })

  it('E10: remainders, zero rate, month-end due days and the refused schedule', () => {
    const plan = planOf({
      loanAmount: c('1,000.70'),
      rateBp: 100,
      releaseDate: '2026-01-10',
      firstDueDate: '2026-01-31',
    })
    expectSchedule(plan, [
      ['2026-01-31', '166.78', '10.01', '176.79', '833.92'],
      ['2026-02-28', '166.78', '10.01', '176.79', '667.14'],
      ['2026-03-31', '166.78', '10.01', '176.79', '500.36'],
      ['2026-04-30', '166.78', '10.01', '176.79', '333.58'],
      ['2026-05-31', '166.78', '10.01', '176.79', '166.80'],
      ['2026-06-30', '166.80', '9.99', '176.79', '0.00'],
    ])

    for (const method of ['flat', 'diminishing'] as const) {
      const free = planOf({ loanAmount: c('1,000.00'), rateBp: 0, termMonths: 3, method })
      expect(free.instalments.map((i) => [i.principal, i.interest])).toEqual([
        [c('333.33'), 0],
        [c('333.33'), 0],
        [c('333.34'), 0],
      ])
    }

    const dates = (terms: Partial<LoanTerms>, count: number) =>
      planOf({ rateBp: 0, ...terms })
        .instalments.slice(0, count)
        .map((i) => i.dueDate)
    expect(dates({ releaseDate: '2026-01-10', firstDueDate: '2026-01-31' }, 4)).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
    ])
    expect(dates({ releaseDate: '2024-01-10', firstDueDate: '2024-01-31' }, 3)).toEqual([
      '2024-01-31',
      '2024-02-29',
      '2024-03-31',
    ])
    expect(dates({ releaseDate: '2026-02-01', firstDueDate: '2026-02-28' }, 3)).toEqual([
      '2026-02-28',
      '2026-03-28',
      '2026-04-28',
    ])
    const semi = { scheduleType: 'semi_monthly', dueDays: [15, 31] } as const
    expect(dates({ ...semi, dueDays: [15, 31], releaseDate: '2026-01-10', firstDueDate: '2026-01-31' }, 5)).toEqual([
      '2026-01-31',
      '2026-02-15',
      '2026-02-28',
      '2026-03-15',
      '2026-03-31',
    ])

    expect(
      codeOf({
        loanAmount: c('100.00'),
        rateBp: 1,
        termMonths: 60,
        scheduleType: 'semi_monthly',
        dueDays: [15, 30],
        firstDueDate: '2026-01-30',
      }),
    ).toBe('negative_interest')
  })

  it('accepts a first due date that is a short month\'s end standing for a later day', () => {
    const semi = (dueDays: [number, number], releaseDate: string, firstDueDate: string) =>
      planOf({ scheduleType: 'semi_monthly', dueDays, releaseDate, firstDueDate, rateBp: 0 })
        .instalments.slice(0, 3)
        .map((i) => i.dueDate)
    expect(semi([15, 31], '2026-02-01', '2026-02-28')).toEqual(['2026-02-28', '2026-03-15', '2026-03-31'])
    expect(semi([15, 31], '2026-04-01', '2026-04-30')).toEqual(['2026-04-30', '2026-05-15', '2026-05-31'])
    expect(semi([31, 27], '2025-12-28', '2025-12-31')).toEqual(['2025-12-31', '2026-01-27', '2026-01-31'])
  })
})

describe('schedule limits and refusals', () => {
  const fixed = (amount: number) => ({ name: 'Fee', kind: 'fixed' as const, amount })
  const semi = { scheduleType: 'semi_monthly' as const, dueDays: [15, 30] as [number, number], firstDueDate: '2026-01-30' }

  it.each<[string, Partial<LoanTerms>[], Partial<LoanTerms>[]]>([
    ['invalid_loan_amount', [{ loanAmount: c('10,000,000.00'), downPayment: c('9,000,000.00') }], [{ loanAmount: c('10,000,000.00') + 1 }, { loanAmount: 0 }, { loanAmount: 1_000_000.5 }, { loanAmount: Number.NaN }, { loanAmount: '1000000' as unknown as number }]],
    ['invalid_down_payment', [{ downPayment: 0 }], [{ downPayment: -1 }, { downPayment: c('10,000.00') }, { downPayment: 0.5 }]],
    ['invalid_principal', [{ loanAmount: c('100.00') }, { loanAmount: c('1,000,000.00') }], [{ loanAmount: c('99.99') }, { loanAmount: c('1,000,000.01') }, { downPayment: c('9,900.01') }]],
    ['invalid_rate', [{ rateBp: 0 }, { rateBp: 2000 }], [{ rateBp: -1 }, { rateBp: 2001 }, { rateBp: 1.5 }]],
    ['invalid_term', [{ termMonths: 1 }, { termMonths: 60 }], [{ termMonths: 0 }, { termMonths: 61 }, { termMonths: 1.5 }]],
    ['invalid_method', [], [{ method: 'compound' as 'flat' }]],
    ['invalid_schedule_type', [], [{ scheduleType: 'weekly' as 'monthly' }]],
    ['invalid_penalty', [{ penaltyBp: 0 }, { penaltyBp: 2500 }], [{ penaltyBp: -1 }, { penaltyBp: 2501 }]],
    ['invalid_grace', [{ graceDays: 0 }, { graceDays: 30 }], [{ graceDays: -1 }, { graceDays: 31 }]],
    ['too_many_fees', [{ fees: Array.from({ length: 10 }, () => fixed(1)) }], [{ fees: Array.from({ length: 11 }, () => fixed(1)) }]],
    ['invalid_fee', [{ fees: [{ name: 'F', kind: 'percent', percentBp: 1 }] }], [{ fees: [fixed(0)] }, { fees: [fixed(1.5)] }, { fees: [{ name: ' \u200b\u2800 ', kind: 'fixed', amount: 1 }] }, { fees: [{ name: 'F', kind: 'percent', percentBp: 0 }] }, { fees: [{ name: 'F', kind: 'percent', percentBp: 10_001 }] }, { fees: [{ name: 'F', kind: 'other' as 'fixed', amount: 1 }] }]],
    ['fees_too_high', [{ fees: [fixed(c('10,000.00') - 1)] }], [{ fees: [fixed(c('10,000.00'))] }, { fees: [{ name: 'F', kind: 'percent', percentBp: 10_000 }] }, { fees: [fixed(c('5,000.00')), fixed(c('5,000.00'))] }, { fees: [fixed(Number.MAX_SAFE_INTEGER), fixed(Number.MAX_SAFE_INTEGER)] }]],
    ['invalid_date', [], [{ releaseDate: '2026-02-30' }, { releaseDate: '' }, { firstDueDate: '2026-2-15' }, { firstDueDate: '2025-02-29' }]],
    ['release_in_future', [{ releaseDate: TODAY, firstDueDate: '2027-01-15' }], [{ releaseDate: '2026-12-31', firstDueDate: '2027-01-15' }]],
    ['first_due_out_of_range', [{ firstDueDate: '2026-01-16' }, { firstDueDate: '2026-03-16' }], [{ firstDueDate: '2026-01-15' }, { firstDueDate: '2026-03-17' }, { firstDueDate: '2026-01-14' }]],
    ['invalid_due_days', [{ ...semi, dueDays: [27, 31] , firstDueDate: '2026-01-27' }], [{ ...semi, dueDays: [15, 15] }, { ...semi, dueDays: [28, 30] }, { ...semi, dueDays: [30, 31] }, { ...semi, dueDays: [0, 15] }, { ...semi, dueDays: [15, 32] }, { ...semi, dueDays: null }, { dueDays: [5, 20] }]],
    ['first_due_not_due_day', [semi], [{ ...semi, firstDueDate: '2026-01-29' }, { ...semi, dueDays: [15, 31], firstDueDate: '2026-01-30' }]],
    ['principal_part_not_positive', [], [{ loanAmount: c('100.00'), rateBp: 2000, termMonths: 60, method: 'diminishing' }]],
  ])('%s', (code, accepted, refused) => {
    for (const terms of accepted) expect(codeOf(terms)).toBe('ok')
    for (const terms of refused) expect(codeOf(terms)).toBe(code)
  })

  it('answers the first failing check in the documented order', () => {
    expect(codeOf({ loanAmount: 0, rateBp: -1 })).toBe('invalid_loan_amount')
    expect(codeOf({ rateBp: -1, termMonths: 0 })).toBe('invalid_rate')
    expect(codeOf({ fees: [fixed(c('10,000.00'))], releaseDate: 'x' })).toBe('fees_too_high')
  })

  it('flags a release date in the past', () => {
    expect(planOf({}).releaseIsPast).toBe(true)
    expect(planOf({ releaseDate: TODAY, firstDueDate: '2027-01-15' }).releaseIsPast).toBe(false)
  })
})

describe('sweep of random valid inputs', () => {
  it('always sums to the principal and ends at 0.00 in whole centavos', () => {
    let state = 20261230
    const random = (min: number, max: number) => {
      state = (state * 48271) % 2147483647
      return min + (state % (max - min + 1))
    }
    let accepted = 0
    for (let i = 0; i < 4000; i++) {
      const scheduleType = random(0, 1) ? ('monthly' as const) : ('semi_monthly' as const)
      const principal = i % 3 === 0 ? random(10_000, 11_000) : i % 3 === 1 ? random(99_999_000, 100_000_000) : random(10_000, 100_000_000)
      const terms: LoanTerms = {
        ...E1,
        loanAmount: principal,
        rateBp: random(0, 2000),
        termMonths: random(1, 60),
        method: random(0, 1) ? 'flat' : 'diminishing',
        scheduleType,
        dueDays: scheduleType === 'monthly' ? null : [15, 30],
        firstDueDate: scheduleType === 'monthly' ? '2026-02-15' : '2026-01-30',
      }
      const result = planLoan(terms, TODAY)
      if (!result.ok) {
        expect(['principal_part_not_positive', 'negative_interest']).toContain(result.code)
        continue
      }
      accepted++
      const { instalments } = result.plan
      let paid = 0
      for (const [n, row] of instalments.entries()) {
        paid += row.principal
        expect(Number.isSafeInteger(row.total) && row.principal > 0 && row.interest >= 0).toBe(true)
        expect(row.balance).toBe(principal - paid)
        if (n > 0) expect(row.dueDate > instalments[n - 1]!.dueDate).toBe(true)
      }
      expect(paid).toBe(principal)
      expect(instalments.at(-1)!.balance).toBe(0)
    }
    expect(accepted).toBeGreaterThan(2000)
  })
})

describe('penalties (E6)', () => {
  const at = (date: string, entries: Partial<LoanEntry>[] = [], terms: Partial<LoanTerms> = {}) =>
    replayLoan(saved(terms, entries), date)
  const first = (loan: LoanReplay) => loan.instalments[0]!

  it('case A: paid in full on the last grace day', () => {
    expect(first(at('2026-02-19', [pay('2026-02-18', '2,166.67')]))).toMatchObject({ penalty: 0, status: 'paid' })
    expect(first(at('2026-02-15')).status).toBe('due_today')
    expect(first(at('2026-02-16')).status).toBe('overdue')
  })

  it('case B: nothing paid, charged on D+g+1 and not before', () => {
    expect(first(at('2026-02-18'))).toMatchObject({ penalty: 0, unpaid: c('2,166.67') })
    expect(first(at('2026-02-19'))).toMatchObject({ penalty: c('108.33'), unpaid: c('2,275.00') })
  })

  it('case C: part paid in grace, charged once, then cleared penalty first', () => {
    const part = pay('2026-02-18', '1,000.00')
    const loan = at('2026-02-19', [part])
    expect(loan.allocations[0]!.cash).toEqual(shares([[1, '0.00', '500.00', '500.00']]))
    expect(first(loan)).toMatchObject({ penalty: c('58.33'), unpaidPrincipal: c('1,166.67'), unpaid: c('1,225.00') })
    expect(first(at('2026-03-10', [part])).unpaid).toBe(c('1,225.00'))

    const cleared = at('2026-02-19', [part, pay('2026-02-19', '1,225.00')])
    expect(cleared.allocations[1]!.cash).toEqual(shares([[1, '58.33', '0.00', '1,166.67']]))
    expect(first(cleared).status).toBe('paid')
  })

  it('with grace 0 and 30 the penalty date moves', () => {
    expect(first(at('2026-02-15', [], { graceDays: 0 })).penalty).toBe(0)
    expect(first(at('2026-02-16', [], { graceDays: 0 })).penalty).toBe(c('108.33'))
    expect(first(at('2026-03-17', [], { graceDays: 30 })).penalty).toBe(0)
    expect(first(at('2026-03-18', [], { graceDays: 30 })).penalty).toBe(c('108.33'))
  })
})

describe('allocation by replay (E7, E9)', () => {
  it('E7: a partial payment, then an advance payment across instalments', () => {
    const one = replayLoan(saved({}, [pay('2026-02-10', '1,000.00')]), '2026-02-10')
    expect(one.allocations[0]!.cash).toEqual(shares([[1, '0.00', '500.00', '500.00']]))
    expect(one.instalments[0]).toMatchObject({ status: 'partial', unpaid: c('1,166.67') })
    expect(one.totalOwed).toBe(c('12,000.00'))

    const entries = [pay('2026-02-10', '1,000.00'), pay('2026-02-15', '5,000.00')]
    const two = replayLoan(saved({}, entries), '2026-02-15')
    expect(two.allocations[1]!.cash).toEqual(
      shares([
        [1, '0.00', '0.00', '1,166.67'],
        [2, '0.00', '500.00', '1,666.67'],
        [3, '0.00', '500.00', '1,166.66'],
      ]),
    )
    expectState(two, [
      ['0.00', '0.00', '0.00', '0.00', 'paid'],
      ['0.00', '0.00', '0.00', '0.00', 'paid'],
      ['0.00', '0.00', '500.01', '500.01', 'partial'],
      ['0.00', '500.00', '1,666.67', '2,166.67', 'upcoming'],
      ['0.00', '500.00', '1,666.67', '2,166.67', 'upcoming'],
      ['0.00', '500.00', '1,666.65', '2,166.65', 'upcoming'],
    ])
    expect(two.totalOwed).toBe(c('7,000.00'))
    expect(two.instalments.map((i) => [i.principal, i.interest])).toEqual(
      planOf({}).instalments.map((i) => [i.principal, i.interest]),
    )
    expect(replayLoan(saved({}, entries), '2026-04-19').instalments[2]!.penalty).toBe(c('25.00'))
  })

  const X = pay('2026-03-01', '2,275.00')
  const Y = pay('2026-02-16', '2,166.67')

  it('E9 step 1: the penalty is paid first', () => {
    const loan = replayLoan(saved({}, [X]), '2026-03-03')
    expect(loan.allocations[0]!.cash).toEqual(shares([[1, '108.33', '500.00', '1,666.67']]))
    expect(loan.totalOwed).toBe(c('10,833.33'))
  })

  it('E9 step 2: a backdated payment removes the penalty and moves the later one on', () => {
    const loan = replayLoan(saved({}, [X, Y]), '2026-03-03')
    expect(loan.allocations.map((a) => [a.entryId, a.cash])).toEqual([
      [2, shares([[1, '0.00', '500.00', '1,666.67']])],
      [1, shares([[2, '0.00', '500.00', '1,666.67'], [3, '0.00', '108.33', '0.00']])],
    ])
    expectState(loan, [
      ['0.00', '0.00', '0.00', '0.00', 'paid'],
      ['0.00', '0.00', '0.00', '0.00', 'paid'],
      ['0.00', '391.67', '1,666.67', '2,058.34', 'partial'],
      ['0.00', '500.00', '1,666.67', '2,166.67', 'upcoming'],
      ['0.00', '500.00', '1,666.67', '2,166.67', 'upcoming'],
      ['0.00', '500.00', '1,666.65', '2,166.65', 'upcoming'],
    ])
    expect(loan.totalOwed).toBe(c('8,558.33'))
    // The same whatever order the entries arrive in.
    const state = saved({}, [X, Y])
    expect(replayLoan({ ...state, entries: [...state.entries].reverse() }, '2026-03-03')).toEqual(loan)
  })

  it('E9 step 3: reversing it brings the penalty back, on any date of reversal', () => {
    for (const date of ['2026-01-15', '2026-03-03']) {
      const loan = replayLoan(saved({}, [X, Y, reverse(date, 2)]), '2026-03-03')
      expectState(loan, [
        ['0.00', '0.00', '0.00', '0.00', 'paid'],
        ['0.00', '500.00', '1,666.67', '2,166.67', 'upcoming'],
        ['0.00', '500.00', '1,666.67', '2,166.67', 'upcoming'],
        ['0.00', '500.00', '1,666.67', '2,166.67', 'upcoming'],
        ['0.00', '500.00', '1,666.67', '2,166.67', 'upcoming'],
        ['0.00', '500.00', '1,666.65', '2,166.65', 'upcoming'],
      ])
      expect(loan.totalOwed).toBe(c('10,833.33'))
      expect(loan.instalments[0]!.penalty).toBe(c('108.33'))
    }
  })

  it('E9 refused variant: the backdated payment would leave cash over', () => {
    const state = saved({}, [pay('2026-03-01', '13,108.33')])
    expect(replayLoan(state, '2026-03-03').status).toBe('fully_paid')
    expect(checkPayment(state, { date: '2026-02-16', amount: c('2,166.67') }, '2026-03-03')).toEqual({
      ok: false,
      code: 'nothing_owed',
    })
    // The same while something is still owed: 0.01 short of everything.
    const nearly = saved({}, [pay('2026-03-01', '13,108.32')])
    expect(checkPayment(nearly, { date: '2026-02-16', amount: c('2,166.67') }, '2026-03-03')).toEqual({
      ok: false,
      code: 'would_leave_excess',
    })
  })
})

describe('early payoff (E8)', () => {
  const paid = pay('2026-02-15', '2,166.67')
  const state = () => saved({}, [paid])
  const DAY = '2026-03-25'

  it('the state just before', () => {
    const loan = replayLoan(state(), DAY)
    expectState(loan, [
      ['0.00', '0.00', '0.00', '0.00', 'paid'],
      ['108.33', '500.00', '1,666.67', '2,275.00', 'overdue'],
      ['0.00', '500.00', '1,666.67', '2,166.67', 'upcoming'],
      ['0.00', '500.00', '1,666.67', '2,166.67', 'upcoming'],
      ['0.00', '500.00', '1,666.67', '2,166.67', 'upcoming'],
      ['0.00', '500.00', '1,666.65', '2,166.65', 'upcoming'],
    ])
    expect([loan.totalOwed, loan.unpaidPrincipal, loan.overdue]).toEqual([
      c('10,941.66'),
      c('8,333.33'),
      c('2,275.00'),
    ])
  })

  it.each<[string, string, string, Rows, Rows]>([
    [
      'A',
      '2,000.00',
      '8,941.66',
      [
        [3, '0.00', '500.00', '0.00'],
        [4, '0.00', '500.00', '0.00'],
        [5, '0.00', '500.00', '0.00'],
        [6, '0.00', '500.00', '0.00'],
      ],
      [
        [2, '108.33', '500.00', '1,666.67'],
        [3, '0.00', '0.00', '1,666.67'],
        [4, '0.00', '0.00', '1,666.67'],
        [5, '0.00', '0.00', '1,666.67'],
        [6, '0.00', '0.00', '1,666.65'],
      ],
    ],
    [
      'B',
      '2,700.00',
      '8,241.66',
      [
        [2, '108.33', '500.00', '0.00'],
        [3, '0.00', '500.00', '0.00'],
        [4, '0.00', '500.00', '0.00'],
        [5, '0.00', '500.00', '0.00'],
        [6, '0.00', '500.00', '91.67'],
      ],
      [
        [2, '0.00', '0.00', '1,666.67'],
        [3, '0.00', '0.00', '1,666.67'],
        [4, '0.00', '0.00', '1,666.67'],
        [5, '0.00', '0.00', '1,666.67'],
        [6, '0.00', '0.00', '1,574.98'],
      ],
    ],
    [
      'C',
      '10,941.66',
      '0.00',
      [
        [2, '108.33', '500.00', '1,666.67'],
        [3, '0.00', '500.00', '1,666.67'],
        [4, '0.00', '500.00', '1,666.67'],
        [5, '0.00', '500.00', '1,666.67'],
        [6, '0.00', '500.00', '1,666.65'],
      ],
      [],
    ],
  ])('case %s: discount %s', (_, discount, cash, discounted, cashRows) => {
    const result = checkPayoff(state(), { date: DAY, discount: c(discount), reason: 'early payoff' }, DAY)
    if (!result.ok) throw new Error(result.code)
    expect([result.owed, result.cash]).toEqual([c('10,941.66'), c(cash)])
    expect(result.after.allocations[1]).toEqual({ entryId: 2, discount: shares(discounted), cash: shares(cashRows) })
    expect(result.after).toMatchObject({ status: 'fully_paid', totalOwed: 0, unpaidPrincipal: 0, overdue: 0 })
    expect(result.after.instalments.map((i) => i.status)).toEqual(Array(6).fill('paid'))
    expect(result.after.instalments.map((i) => i.principal + i.interest)).toEqual(planOf({}).instalments.map((i) => i.total))

    // Reversing it, zero cash included, voids the discount and the loan is Active again.
    const reversed = replayLoan(saved({}, [paid, payoff(DAY, cash, discount), reverse(DAY, 2)]), DAY)
    expect(reversed).toEqual(replayLoan(state(), DAY))
  })
})

describe('new entries', () => {
  const AS_OF = '2026-03-25'
  const open = () => saved({}, [pay('2026-02-15', '2,166.67')])
  const paidOff = () => saved({}, [pay('2026-02-15', '2,166.67'), payoff('2026-03-20', '8,941.66', '2,000.00')])
  const fullyPaid = () => saved({}, [pay('2026-02-15', '13,000.00')])
  const cancelled = () => saved({}, [{ type: 'cancel', date: '2026-02-01' }])

  const payment = (state: LoanState, date: string, amount: number, asOf = AS_OF) => {
    const result = checkPayment(state, { date, amount }, asOf)
    return result.ok ? 'ok' : result.code
  }
  const off = (state: LoanState, date: string, discount: number, reason: string | null = 'r', asOf = AS_OF) => {
    const result = checkPayoff(state, { date, discount, reason }, asOf)
    return result.ok ? 'ok' : result.code
  }
  const undo = (state: LoanState, targetId: number, date = AS_OF, reason = 'r') => {
    const result = checkReversal(state, { targetId, date, reason }, AS_OF)
    return result.ok ? 'ok' : result.code
  }
  const cancel = (state: LoanState, date = AS_OF, reason = 'r') => {
    const result = checkCancel(state, { date, reason }, AS_OF)
    return result.ok ? 'ok' : result.code
  }

  it('payments', () => {
    // Owed on 25 Mar: 10,941.66.
    expect(payment(open(), AS_OF, c('10,941.66'))).toBe('ok')
    expect(payment(open(), AS_OF, c('10,941.66') + 1)).toBe('amount_above_owed')
    // On 18 Mar, the last grace day of instalment 2, its penalty does not count.
    expect(payment(open(), '2026-03-18', c('10,833.33'))).toBe('ok')
    expect(payment(open(), '2026-03-18', c('10,833.33') + 1)).toBe('amount_above_owed')
    expect(payment(saved(), '2026-01-15', 100)).toBe('ok')
    expect(payment(open(), '2026-01-14', 100)).toBe('date_before_release')
    expect(payment(open(), '2026-03-26', 100)).toBe('date_in_future')
    expect(payment(open(), '2026-02-30', 100)).toBe('invalid_date')
    for (const amount of [0, -1, 1.5, Number.NaN]) expect(payment(open(), AS_OF, amount)).toBe('invalid_amount')
    expect(payment(fullyPaid(), AS_OF, 1)).toBe('nothing_owed')
    expect(payment(cancelled(), AS_OF, 1)).toBe('loan_cancelled')
    for (const date of ['2026-03-19', '2026-03-20', AS_OF]) expect(payment(paidOff(), date, 1)).toBe('loan_has_payoff')
  })

  it('a backdated payment counts only what came before it', () => {
    // Everything but 0.01 was paid on 25 Mar; anything backdated beyond that 0.01 has nowhere to go.
    const nearly = saved({}, [pay('2026-02-15', '2,166.67'), pay('2026-03-25', '10,941.65')])
    expect(payment(nearly, '2026-03-18', 1)).toBe('ok')
    expect(payment(nearly, '2026-03-18', c('108.33') + 2)).toBe('would_leave_excess')
  })

  it('payoffs', () => {
    expect(off(open(), AS_OF, 0, null)).toBe('ok')
    expect(off(open(), AS_OF, c('10,941.66'))).toBe('ok')
    expect(off(open(), AS_OF, c('10,941.66') + 1)).toBe('discount_above_owed')
    expect(off(open(), AS_OF, -1)).toBe('invalid_amount')
    expect(off(open(), AS_OF, 0.5)).toBe('invalid_amount')
    for (const reason of [null, '', '  ', '\u200b']) expect(off(open(), AS_OF, 1, reason)).toBe('reason_required')
    expect(off(open(), '2026-03-26', 0)).toBe('date_in_future')
    expect(off(open(), '2026-01-14', 0)).toBe('date_before_release')
    expect(off(open(), '2026-02-14', 0)).toBe('payoff_before_payment')
    expect(off(open(), '2026-02-15', 0)).toBe('ok')
    expect(off(fullyPaid(), AS_OF, 0)).toBe('nothing_owed')
    expect(off(paidOff(), AS_OF, 0)).toBe('loan_has_payoff')
    expect(off(cancelled(), AS_OF, 0)).toBe('loan_cancelled')
  })

  it('reversals', () => {
    expect(undo(open(), 1)).toBe('ok')
    expect(undo(open(), 1, '2026-01-15')).toBe('ok')
    expect(undo(open(), 99)).toBe('entry_not_found')
    expect(undo(open(), 1, '2026-03-26')).toBe('date_in_future')
    expect(undo(open(), 1, '2026-01-14')).toBe('date_before_release')
    expect(undo(open(), 1, 'x')).toBe('invalid_date')
    expect(undo(open(), 1, AS_OF, ' ')).toBe('reason_required')
    const reversed = saved({}, [pay('2026-02-15', '2,166.67'), reverse('2026-02-16', 1)])
    expect(undo(reversed, 1)).toBe('entry_already_reversed')
    expect(undo(reversed, 2)).toBe('entry_not_reversible')
    expect(undo(cancelled(), 1)).toBe('loan_cancelled')
    expect(undo(paidOff(), 1)).toBe('loan_has_payoff')
    expect(undo(paidOff(), 2)).toBe('ok')
  })

  it('cancellation', () => {
    expect(cancel(saved())).toBe('ok')
    expect(cancel(saved({}, [pay('2026-02-15', '2,166.67'), reverse('2026-02-16', 1)]))).toBe('ok')
    expect(cancel(open())).toBe('loan_has_payments')
    expect(cancel(paidOff())).toBe('loan_has_payments')
    expect(cancel(cancelled())).toBe('loan_cancelled')
    expect(cancel(saved(), '2026-03-26')).toBe('date_in_future')
    expect(cancel(saved(), '2026-01-14')).toBe('date_before_release')
    expect(cancel(saved(), AS_OF, '')).toBe('reason_required')
    expect(cancel(saved(), '')).toBe('invalid_date')
  })
})

describe('cancelled loans and inconsistent data', () => {
  it('a cancelled loan owes nothing and its instalments have no status', () => {
    const loan = replayLoan(saved({}, [{ type: 'cancel', date: '2026-03-01' }]), TODAY)
    expect(loan).toMatchObject({ status: 'cancelled', totalOwed: 0, unpaidPrincipal: 0, overdue: 0, allocations: [] })
    for (const row of loan.instalments) expect(row).toMatchObject({ status: null, penalty: 0, unpaid: 0 })
    expect(lenderTotals([saved({}, [{ type: 'cancel', date: '2026-03-01' }])], TODAY)).toEqual({
      activeLoans: 0,
      principalOutstandingCentavos: 0,
      overdueCentavos: 0,
    })
  })

  const base = () => saved({}, [pay('2026-02-15', '2,166.67')])
  it.each<[string, LoanState]>([
    ['cash left over', saved({}, [pay('2026-02-15', '13,000.01')])],
    ['a payment after the loan is paid', saved({}, [pay('2026-02-15', '13,000.00'), pay('2026-02-15', '0.01')])],
    ['a payoff that is not what is owed', saved({}, [payoff('2026-02-15', '12,999.99', '0.00')])],
    ['a payment after a payoff', saved({}, [payoff('2026-02-15', '13,000.00', '0.00'), pay('2026-02-16', '1.00')])],
    ['a missing instalment', { ...base(), instalments: base().instalments.slice(0, 5) }],
    ['no instalments', { ...base(), instalments: [], instalmentCount: 0 }],
    ['a schedule short of the principal', { ...base(), principal: c('10,000.01') }],
    ['an entry in the future', saved({}, [pay('2026-12-31', '1.00')])],
    ['a reversal of nothing', saved({}, [reverse('2026-02-15', 9)])],
    ['a cancellation with a payment', saved({}, [pay('2026-02-15', '1.00'), { type: 'cancel', date: '2026-02-15' }])],
    ['a payment of nothing', saved({}, [pay('2026-02-15', '0.00')])],
    ['an unsafe number', saved({}, [{ cash: 2 ** 53 }])],
  ])('fails loudly on %s', (_, state) => {
    expect(() => replayLoan(state, TODAY)).toThrow(InconsistentLoan)
    expect(() => lenderTotals([base(), state], TODAY)).toThrow(InconsistentLoan)
  })
})

describe('dates', () => {
  it('counts days across leap years and reads them back', () => {
    for (let day = dayNumber(parseDate('2023-12-25')!); day < dayNumber(parseDate('2029-01-05')!); day++) {
      expect(dayNumber(parseDate(dateOfDay(day))!)).toBe(day)
    }
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2000-02-28', 1)).toBe('2000-02-29')
    expect(addDays('2100-02-28', 1)).toBe('2100-03-01')
  })

  it('takes the Manila day from a time', () => {
    // 2026-12-30 15:59:59 UTC is still the 30th in Manila; a second later it is the 31st.
    expect(manilaDate(Date.UTC(2026, 11, 30, 15, 59, 59) / 1000)).toBe('2026-12-30')
    expect(manilaDate(Date.UTC(2026, 11, 30, 16, 0, 0) / 1000)).toBe('2026-12-31')
  })
})

describe('the seeded loans', () => {
  // Figures from the sheet: 5,500.00 (E7) + 8,333.33 (E8) + 10,000.00 (E2), and 2,275.00 (E8) + 1,970.17 (E2).
  const demo = { activeLoans: 3, principalOutstandingCentavos: c('23,833.33'), overdueCentavos: c('4,245.17') }
  // E5 with instalments 1 and 2 late: 2 x (3,795.49 + 189.77 penalty).
  const shut = { activeLoans: 1, principalOutstandingCentavos: c('20,333.00'), overdueCentavos: c('7,970.52') }

  it('give the same totals on any day they are seeded', () => {
    for (let day = dayNumber(parseDate('2027-01-01')!); day <= dayNumber(parseDate('2028-12-31')!); day++) {
      const today = dateOfDay(day)
      const books = (code: string) =>
        seedLoans(today)
          .filter((loan) => loan.lender === code)
          .map((loan) => ({
            ...loan,
            principal: loan.loanAmount - loan.downPayment,
            instalmentCount: 6,
            entries: loan.entries.map((entry) => ({ ...entry, id: entry.seq, targetId: entry.targetSeq })),
          }))
      expect([today, lenderTotals(books('DEMA23'), today)]).toEqual([today, demo])
      expect([today, lenderTotals(books('SHUT23'), today)]).toEqual([today, shut])
    }
  })
})
