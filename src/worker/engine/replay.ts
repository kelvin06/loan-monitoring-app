// A saved loan and its entries, replayed to a given day: penalties, allocation, unpaid amounts and
// statuses (docs/loan-rules.md). Nothing here is stored.
import { addDays, isDate } from './dates'
import { basisPointsOf, isAmount, isBetween, sum } from './money'
import { ExcessCash, InconsistentLoan } from './refusal'

export type EntryType = 'payment' | 'payoff' | 'reversal' | 'cancel'

export interface LoanEntry {
  id: number
  /** Entry order within the loan. */
  seq: number
  type: EntryType
  date: string
  cash: number
  discount: number
  /** The entry a reversal undoes; null otherwise. */
  targetId: number | null
}

/** A loan as it is stored: the locked schedule and every entry, in any order. */
export interface LoanState {
  principal: number
  instalmentCount: number
  releaseDate: string
  penaltyBp: number
  graceDays: number
  instalments: { number: number; dueDate: string; principal: number; interest: number }[]
  entries: LoanEntry[]
}

export type InstalmentStatus = 'paid' | 'overdue' | 'due_today' | 'partial' | 'upcoming'
export type LoanStatus = 'active' | 'fully_paid' | 'cancelled'

export interface InstalmentState {
  number: number
  dueDate: string
  principal: number
  interest: number
  /** Penalty charged, paid or not. */
  penalty: number
  unpaidPenalty: number
  unpaidInterest: number
  unpaidPrincipal: number
  unpaid: number
  /** Null on a cancelled loan. */
  status: InstalmentStatus | null
}

export interface Amounts {
  penalty: number
  interest: number
  principal: number
}

export interface Share extends Amounts {
  number: number
}

/** Where one active payment or payoff went. Rows are in instalment order. */
export interface Allocation {
  entryId: number
  cash: Share[]
  discount: Share[]
}

export interface LoanReplay {
  status: LoanStatus
  instalments: InstalmentState[]
  /** In replay order. */
  allocations: Allocation[]
  totalOwed: number
  unpaidPrincipal: number
  /** Unpaid principal, interest and penalties of Overdue instalments. */
  overdue: number
}

type Part = keyof Amounts

interface Open extends Amounts {
  number: number
  dueDate: string
  /** The last day a payment is on time: the due date plus the grace days. */
  onTimeUntil: string
  charged: boolean
  penaltyCharged: number
  cashPaid: number
  scheduled: { principal: number; interest: number }
}

const inconsistent = (what: string) => new InconsistentLoan(what)

function checkLoan(loan: LoanState, asOf: string): Open[] {
  if (!isDate(asOf)) throw new RangeError('asOf is not a date')
  if (!isDate(loan.releaseDate) || !isBetween(loan.penaltyBp, 0, 2500) || !isBetween(loan.graceDays, 0, 30)) {
    throw inconsistent('loan terms')
  }
  if (loan.instalments.length === 0 || loan.instalments.length !== loan.instalmentCount) {
    throw inconsistent('instalments are missing or extra')
  }

  let previous = loan.releaseDate
  const open = [...loan.instalments]
    .sort((a, b) => a.number - b.number)
    .map((row, i) => {
      if (row.number !== i + 1 || !isDate(row.dueDate) || row.dueDate <= previous) throw inconsistent('schedule order')
      if (!isAmount(row.principal) || row.principal === 0 || !isAmount(row.interest)) throw inconsistent('schedule amount')
      previous = row.dueDate
      return {
        number: row.number,
        dueDate: row.dueDate,
        onTimeUntil: addDays(row.dueDate, loan.graceDays),
        penalty: 0,
        interest: row.interest,
        principal: row.principal,
        charged: false,
        penaltyCharged: 0,
        cashPaid: 0,
        scheduled: { principal: row.principal, interest: row.interest },
      }
    })
  if (sum(open.map((row) => row.principal)) !== loan.principal) throw inconsistent('schedule does not add up')
  return open
}

/** The payments and payoffs that no reversal undoes, by date then entry order, and whether the loan is cancelled. */
export function activeEntries(loan: LoanState, asOf: string): { active: LoanEntry[]; cancelled: boolean } {
  const byId = new Map<number, LoanEntry>()
  const sequence = new Set<number>()
  for (const entry of loan.entries) {
    if (byId.has(entry.id) || sequence.has(entry.seq)) throw inconsistent('duplicate entry')
    byId.set(entry.id, entry)
    sequence.add(entry.seq)
    if (!isDate(entry.date) || entry.date < loan.releaseDate || entry.date > asOf) throw inconsistent('entry date')
    if (!isAmount(entry.cash) || !isAmount(entry.discount)) throw inconsistent('entry amount')
    const fits =
      (entry.type === 'payment' && entry.cash > 0 && entry.discount === 0) ||
      (entry.type === 'payoff' && entry.cash + entry.discount > 0) ||
      ((entry.type === 'reversal' || entry.type === 'cancel') && entry.cash === 0 && entry.discount === 0)
    if (!fits || (entry.type === 'reversal') !== (entry.targetId !== null)) throw inconsistent('entry type')
  }

  const reversed = new Set<number>()
  for (const entry of loan.entries) {
    if (entry.type !== 'reversal') continue
    const target = byId.get(entry.targetId!)
    if (!target || (target.type !== 'payment' && target.type !== 'payoff') || reversed.has(target.id)) {
      throw inconsistent('reversal')
    }
    reversed.add(target.id)
  }

  const active = loan.entries
    .filter((entry) => (entry.type === 'payment' || entry.type === 'payoff') && !reversed.has(entry.id))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.seq - b.seq))
  const cancels = loan.entries.filter((entry) => entry.type === 'cancel').length
  if (cancels > 1 || (cancels === 1 && active.length > 0)) throw inconsistent('cancelled loan with payments')
  // A payoff closes the loan, so nothing comes after it.
  if (active.slice(0, -1).some((entry) => entry.type === 'payoff')) throw inconsistent('entry after a payoff')
  return { active, cancelled: cancels === 1 }
}

/** Charges, once, each instalment whose last grace day is before `date`, on what is unpaid by then. */
function chargePenalties(open: Open[], penaltyBp: number, date: string): void {
  for (const row of open) {
    if (row.charged || row.onTimeUntil >= date) continue
    row.charged = true
    row.penaltyCharged = basisPointsOf(row.principal + row.interest, penaltyBp)
    row.penalty = row.penaltyCharged
  }
}

const unpaidOf = (row: Amounts) => row.penalty + row.interest + row.principal

/** Takes `amount` from the given parts of the rows, in that order, and answers what was left over. */
function take(rows: Open[], parts: Part[], amount: number, shares: Map<number, Share>): number {
  for (const row of rows) {
    for (const part of parts) {
      const taken = Math.min(amount, row[part])
      if (taken === 0) continue
      row[part] -= taken
      amount -= taken
      let share = shares.get(row.number)
      if (!share) shares.set(row.number, (share = { number: row.number, penalty: 0, interest: 0, principal: 0 }))
      share[part] += taken
    }
  }
  return amount
}

const inOrder = (shares: Map<number, Share>) => [...shares.values()].sort((a, b) => a.number - b.number)

function apply(open: Open[], entry: LoanEntry): Allocation {
  const discount = new Map<number, Share>()
  const cash = new Map<number, Share>()

  if (entry.type === 'payoff') {
    if (entry.cash + entry.discount !== sum(open.map(unpaidOf))) throw inconsistent('payoff does not equal what is owed')
    // Interest, then penalty, then principal; each from the latest instalment backwards.
    const latestFirst = [...open].reverse()
    let left = entry.discount
    for (const part of ['interest', 'penalty', 'principal'] as const) left = take(latestFirst, [part], left, discount)
  }

  if (take(open, ['penalty', 'interest', 'principal'], entry.cash, cash) > 0) throw new ExcessCash()
  for (const row of open) row.cashPaid += sumOfShare(cash.get(row.number))
  return { entryId: entry.id, cash: inOrder(cash), discount: inOrder(discount) }
}

const sumOfShare = (share: Share | undefined) => (share ? unpaidOf(share) : 0)

function statusOf(row: Open, asOf: string): InstalmentStatus {
  if (unpaidOf(row) === 0) return 'paid'
  if (asOf > row.dueDate) return 'overdue'
  if (asOf === row.dueDate) return 'due_today'
  return row.cashPaid > 0 ? 'partial' : 'upcoming'
}

/**
 * The loan as it stands on `asOf` (today in Manila). Throws InconsistentLoan for stored data that
 * cannot be, so that no money is ever dropped.
 */
export function replayLoan(loan: LoanState, asOf: string): LoanReplay {
  const open = checkLoan(loan, asOf)
  const { active, cancelled } = activeEntries(loan, asOf)

  const allocations: Allocation[] = []
  if (!cancelled) {
    for (const entry of active) {
      chargePenalties(open, loan.penaltyBp, entry.date)
      allocations.push(apply(open, entry))
    }
    chargePenalties(open, loan.penaltyBp, asOf)
  }

  const instalments = open.map((row): InstalmentState => {
    // A cancelled loan owes nothing.
    const owed = cancelled ? { penalty: 0, interest: 0, principal: 0 } : row
    return {
      number: row.number,
      dueDate: row.dueDate,
      principal: row.scheduled.principal,
      interest: row.scheduled.interest,
      penalty: row.penaltyCharged,
      unpaidPenalty: owed.penalty,
      unpaidInterest: owed.interest,
      unpaidPrincipal: owed.principal,
      unpaid: unpaidOf(owed),
      status: cancelled ? null : statusOf(row, asOf),
    }
  })
  const totalOwed = sum(instalments.map((row) => row.unpaid))

  return {
    status: cancelled ? 'cancelled' : totalOwed === 0 ? 'fully_paid' : 'active',
    instalments,
    allocations,
    totalOwed,
    unpaidPrincipal: sum(instalments.map((row) => row.unpaidPrincipal)),
    overdue: sum(instalments.filter((row) => row.status === 'overdue').map((row) => row.unpaid)),
  }
}
