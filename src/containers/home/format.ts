import type { AirdropMethodCode, AirdropMonthCount, AirdropTokenInfo } from '@/@types'

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/**
 * Base-unit decimal string → grouped token amount. Works on the digits, so quantities above 2^53 stay exact.
 * Keeps at most `maxFraction` decimals (truncated), but never shows a non-zero amount as 0.
 */
export const formatQuantity = (qty: string, decimals: number, maxFraction = 2): string => {
  const digits = qty.padStart(decimals + 1, '0')
  const whole = digits.slice(0, digits.length - decimals).replace(/^0+(?=\d)/, '')
  const fraction = digits.slice(digits.length - decimals)

  let kept = fraction.slice(0, maxFraction).replace(/0+$/, '')
  if (!kept && whole === '0') kept = fraction.replace(/0+$/, '')

  return kept ? `${group(whole)}.${kept}` : group(whole)
}

/** 'YYYY-MM' → 'Mar 2025' */
export const monthLabel = (month: string): string => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`

/** ISO timestamp → 'YYYY-MM-DD' in UTC, the zone the API groups months in. */
export const dateLabel = (iso: string): string => iso.slice(0, 10)

export const totalCount = (months: AirdropMonthCount[]): number => months.reduce((sum, m) => sum + m.count, 0)

export const methodLabel = (method: AirdropMethodCode | null): string =>
  method === 'holders' ? 'Holders' : method === 'delegators' ? 'Delegators' : method === 'custom' ? 'Custom' : '—'

export const tickerLabel = (token: AirdropTokenInfo): string => token.ticker || token.name || `${token.id.slice(0, 8)}…`

export const shortKey = (key: string): string => (key.length > 20 ? `${key.slice(0, 12)}…${key.slice(-7)}` : key)
