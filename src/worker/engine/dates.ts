// Calendar days as 'YYYY-MM-DD' strings, which sort in date order. There is no clock in here: the
// caller says what day it is.

export interface DateParts {
  year: number
  month: number
  day: number
}

export function monthLength(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31
}

/** Null if the text is not a real calendar day written as YYYY-MM-DD. */
export function parseDate(text: unknown): DateParts | null {
  const match = typeof text === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(text) : null
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > monthLength(year, month)) return null
  return { year, month, day }
}

export const isDate = (text: unknown): text is string => parseDate(text) !== null

export function formatDate({ year, month, day }: DateParts): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Days since 1970-01-01 (Howard Hinnant's civil calendar algorithm). */
export function dayNumber({ year, month, day }: DateParts): number {
  const y = month <= 2 ? year - 1 : year
  const era = Math.floor(y / 400)
  const yearOfEra = y - era * 400
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear
  return era * 146097 + dayOfEra - 719468
}

export function dateOfDay(days: number): string {
  const z = days + 719468
  const era = Math.floor(z / 146097)
  const dayOfEra = z - era * 146097
  const yearOfEra = Math.floor(
    (dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36524) - Math.floor(dayOfEra / 146096)) / 365,
  )
  const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100))
  const shifted = Math.floor((5 * dayOfYear + 2) / 153)
  const month = shifted < 10 ? shifted + 3 : shifted - 9
  return formatDate({
    year: yearOfEra + era * 400 + (month <= 2 ? 1 : 0),
    month,
    day: dayOfYear - Math.floor((153 * shifted + 2) / 5) + 1,
  })
}

/** `date` must be a real day. */
export const addDays = (date: string, days: number): string => dateOfDay(dayNumber(parseDate(date)!) + days)

/** The day `day` of the month `months` after that of `from`, or the month's last day if it is shorter. */
export function dayInMonth(from: DateParts, months: number, day: number): string {
  const index = from.year * 12 + from.month - 1 + months
  const year = Math.floor(index / 12)
  const month = index - year * 12 + 1
  return formatDate({ year, month, day: Math.min(day, monthLength(year, month)) })
}

/** The Asia/Manila day (UTC+8, no daylight saving) of a time in Unix seconds. */
export const manilaDate = (unixSeconds: number): string => dateOfDay(Math.floor((unixSeconds + 8 * 3600) / 86400))
