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
