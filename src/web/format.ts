/** What the browser tab says for a page. */
export const documentTitle = (page: string) => `${page} - Loan App`

/**
 * Whole centavos, zero or more, as pesos: 123456 is "₱1,234.56". The digits are split as text, so
 * nothing is divided or rounded.
 */
export function pesos(centavos: number): string {
  const digits = String(centavos).padStart(3, '0')
  return `₱${digits.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, ',')}.${digits.slice(-2)}`
}

// Times from the Worker are Unix seconds; people read them in Manila time.
const manila = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Manila',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

const calendar = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })

/** A `YYYY-MM-DD` date as, for example, "6 Jan 2027". It is a day, not a time: no time zone moves it. */
export function calendarDate(date: string): string {
  const part = Object.fromEntries(calendar.formatToParts(Date.parse(date)).map(({ type, value }) => [type, value]))
  return `${part.day} ${part.month} ${part.year}`
}

/** For example "6 Jan 2027, 14:05". */
export function manilaDateTime(seconds: number): string {
  const part = Object.fromEntries(manila.formatToParts(seconds * 1000).map(({ type, value }) => [type, value]))
  return `${part.day} ${part.month} ${part.year}, ${part.hour}:${part.minute}`
}

/** Whole basis points as a percent: 250 is "2.50%". The digits are split as text. */
export function percent(basisPoints: number): string {
  const digits = String(basisPoints).padStart(3, '0')
  return `${digits.slice(0, -2)}.${digits.slice(-2)}%`
}
