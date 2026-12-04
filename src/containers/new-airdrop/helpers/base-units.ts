import { formatTokenAmountToChain } from '@/functions'

/** A number's shortest decimal form, as `String(n)` writes it: `29`, `0.29`, `1e-7`, `1.5e+21`. */
const DECIMAL_FORM = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/

/**
 * A typed amount in whole tokens → base units, floored: `0.29` with 2 decimals is exactly 29.
 *
 * `formatTokenAmountToChain` multiplies in floating point, so some amounts land just under the whole number and floor
 * to one unit less (`0.29 * 100` is `28.999…`). This shifts the decimal point of the amount's own digits instead.
 * It returns the old result where exact math can't change it: not a finite number, zero (`-0` stays `-0`), or more
 * base units than a JS number holds exactly.
 */
export const toBaseUnits = (amount: number, decimals: number): number => {
  const legacy = formatTokenAmountToChain(amount, decimals)
  if (!Number.isFinite(amount) || amount === 0) return legacy

  const m = DECIMAL_FORM.exec(String(amount))
  if (!m) return legacy

  const [, sign, int, frac = '', exp = '0'] = m
  const digits = BigInt(int + frac)
  const shift = decimals + Number(exp) - frac.length

  let units: bigint
  let hasRemainder = false
  if (shift >= 0) {
    units = digits * 10n ** BigInt(shift)
  } else {
    const divisor = 10n ** BigInt(-shift)
    units = digits / divisor
    hasRemainder = digits % divisor !== 0n
  }
  // floor, like Math.floor: toward −∞ for negative amounts
  if (sign) units = hasRemainder ? -units - 1n : -units

  if (units > BigInt(Number.MAX_SAFE_INTEGER) || units < -BigInt(Number.MAX_SAFE_INTEGER)) return legacy
  return Number(units)
}
