import { formatTokenAmountToChain } from '@/functions'

/** A plain decimal, as typed or as `String(n)` writes it: `29`, `+0.29`, `.5`, `5.`, `1e3`, `1.5e+21`. */
const DECIMAL = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)

/**
 * An amount in whole tokens → base units, floored: `'0.29'` with 2 decimals is exactly 29.
 *
 * `formatTokenAmountToChain` multiplies in floating point, so some amounts land beside the whole number and floor to
 * a unit off (`0.29 * 100` is `28.999…`). This shifts the decimal point of the amount's own digits instead: pass the
 * text as typed, since `Number(text)` already rounds past ~15 significant digits. A number is read as `String(n)`, and
 * text only `Number` reads (hex) as the value it reads. It returns the old result where exact math can't apply: not a
 * finite number, zero, decimals that aren't a whole number, or more base units than a JS number holds exactly.
 */
export const toBaseUnits = (amount: string | number, decimals: number): number => {
  // the old call, on the number as the callers passed it (`-0 || 0` turns -0 into 0)
  const legacy = formatTokenAmountToChain(Number(amount), decimals)
  if (!Number.isInteger(decimals) || decimals < 0) return legacy

  const value = Number(amount)
  if (!Number.isFinite(value) || value === 0) return legacy

  let m = DECIMAL.exec(typeof amount === 'number' ? String(amount) : amount.trim())
  if (!m || !(m[2] || m[3])) m = DECIMAL.exec(String(value))
  if (!m) return legacy

  const [, sign, int = '', frac = '', exp = '0'] = m
  const digits = (int + frac).replace(/^0+/, '')
  if (!digits) return legacy

  const shift = decimals + Number(exp) - frac.length
  // the whole part of digits × 10^shift has digits.length + shift digits: past 16 it's beyond MAX_SAFE_INTEGER
  if (digits.length + shift > 16) return legacy

  let units: bigint
  let hasRemainder: boolean
  if (shift >= 0) {
    units = BigInt(digits) * 10n ** BigInt(shift)
    hasRemainder = false
  } else if (-shift >= digits.length) {
    units = 0n
    hasRemainder = true
  } else {
    const divisor = 10n ** BigInt(-shift)
    units = BigInt(digits) / divisor
    hasRemainder = BigInt(digits) % divisor !== 0n
  }
  // floor, like Math.floor: toward −∞ for negative amounts
  if (sign === '-') units = hasRemainder ? -units - 1n : -units

  if (units > MAX_SAFE || units < -MAX_SAFE) return legacy
  return Number(units)
}
