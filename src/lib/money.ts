/** Exact formatting helpers for integer USD micro-dollars.
 * Monetary amounts cross JSON as decimal strings so PostgreSQL bigint values never
 * pass through IEEE-754 Number and silently lose cents/micros at larger totals.
 */
export type Microusd = string | number | bigint

function asMicrousd(value: Microusd): bigint {
  if (typeof value === 'bigint') return value
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new RangeError('USD micro-dollar amount must be a safe integer or a decimal string')
    return BigInt(value)
  }
  if (!/^-?\d+$/.test(value)) throw new TypeError('USD micro-dollar amount must be an integer decimal string')
  return BigInt(value)
}

export function compareMicrousd(left: Microusd, right: Microusd = 0): -1 | 0 | 1 {
  const a = asMicrousd(left)
  const b = asMicrousd(right)
  return a < b ? -1 : a > b ? 1 : 0
}

export function formatUsdMicrousd(value: Microusd): string {
  const amount = asMicrousd(value)
  const negative = amount < 0n
  const absolute = negative ? -amount : amount
  const wholeDollars = absolute / 1_000_000n
  const fractionalMicros = String(absolute % 1_000_000n).padStart(6, '0')
  const groupedDollars = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(wholeDollars)
  return `${negative ? '-$' : '$'}${groupedDollars}.${fractionalMicros}`
}
