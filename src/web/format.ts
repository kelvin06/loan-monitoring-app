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

/** For example "6 Jan 2027, 14:05". */
export function manilaDateTime(seconds: number): string {
  const part = Object.fromEntries(manila.formatToParts(seconds * 1000).map(({ type, value }) => [type, value]))
  return `${part.day} ${part.month} ${part.year}, ${part.hour}:${part.minute}`
}
