// The lender's due list as two sections. The Worker sorts it and works out the totals.
import type { DueInstalment, DueListResponse } from '../shared/api'

export interface DueSection {
  status: DueInstalment['status']
  title: string
  rows: DueInstalment[]
  totalCentavos: number
  /** What to say when there is nothing in it. */
  none: string
}

/** Due today first, then overdue; each keeps the Worker's order, oldest due date first. */
export function dueSections({ instalments, dueTodayCentavos, overdueCentavos }: DueListResponse): DueSection[] {
  const of = (status: DueInstalment['status']) => instalments.filter((row) => row.status === status)
  return [
    {
      status: 'due_today',
      title: 'Due today',
      rows: of('due_today'),
      totalCentavos: dueTodayCentavos,
      none: 'Nothing is due today. Open Loans to see what is coming up.',
    },
    {
      status: 'overdue',
      title: 'Overdue',
      rows: of('overdue'),
      totalCentavos: overdueCentavos,
      none: 'No overdue instalments. New ones show here the day after their due date.',
    },
  ]
}
