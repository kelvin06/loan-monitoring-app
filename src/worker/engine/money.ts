// Money is whole centavos and rates are whole basis points. No floating point: every division of
// money is done on BigInt.

export const isAmount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

export const isBetween = (value: unknown, min: number, max: number): boolean =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max

/** numerator / denominator, half up. Neither may be negative and the denominator is not zero. */
export const halfUp = (numerator: bigint, denominator: bigint): bigint =>
  (2n * numerator + denominator) / (2n * denominator)

/** `bp` basis points of an amount, half up to the centavo. */
export const basisPointsOf = (amount: number, bp: number): number =>
  Number(halfUp(BigInt(amount) * BigInt(bp), 10_000n))

export function sum(values: number[]): number {
  let total = 0
  for (const value of values) total += value
  if (!Number.isSafeInteger(total)) throw new RangeError('amount too large')
  return total
}
