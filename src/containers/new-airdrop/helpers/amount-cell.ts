/** Why a Custom List amount cell can't be paid, as the Upload File step lists it. */
export const AMOUNT_INVALID = 'Amount is invalid'
export const AMOUNT_TOO_PRECISE = (decimals: number) =>
  `${decimals === 0 ? 'Amount has decimals, but this token has none' : `Amount has more than ${decimals} decimals, this token's maximum`}: round it in the sheet`
export const AMOUNT_TOO_LARGE = 'Amount is too large to pay exactly'
export const AMOUNT_NEGATIVE = 'Amount has a minus sign: only positive amounts can be paid'
export const AMOUNT_DECIMAL_COMMA = 'Amount has a comma that could mean decimals: write 1.5 for decimals, and 1500 or 1,000,000 for thousands'

/** A positive decimal, optionally in exponent form: `29`, `+0.29`, `.5`, `5.`, `1e6`, `1.5E+3`, `1e-7`. */
const DECIMAL = /^\+?(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i
/**
 * An exponent after a digit: an `e`, then only spaces, signs, punctuation or invisible characters before the next digit
 * (`2e6 ADA`, `1E−7` with a Unicode minus, `1e - 7`, `1e(-7)`). The old cleaning would drop all but the digits.
 * A word such as `5 ETH` or `10 each` has a letter after the `e`, so it still gets the old cleaning.
 */
const HAS_EXPONENT = /[\d.]\s*e[\s\p{P}\p{S}\p{Cf}]*\d/iu

/** A minus sign or dash: hyphen-minus, the Unicode minus, hyphens and dashes, small and full-width minus (#180). */
const MINUS = /[-\u2010-\u2015\u2212\uFE63\uFF0D]/
/**
 * The number in a text cell, with its commas: digits, dots and commas only. Commas are kept only as thousands
 * separators that can't be misread: groups of 3 after 1–3 digits, with two groups or more (`1,000,000`) or a dot after
 * them (`1,500.5`). `1,500` alone could be 1.5 written with a decimal comma, so it is refused (#180).
 */
const THOUSANDS = /^\d{1,3}(?:,\d{3})+(?:\.\d*)?$/

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)

export type AmountCell = { units: number; error?: undefined } | { units?: undefined; error: string }

/**
 * A Custom List amount cell → base units, exactly, or why it can't be paid (#132).
 *
 * A number cell is read from its value: `String(n)` gives the shortest digits that are that number, in exponent form
 * when very small or large (`1e-7`, `1e+21`). A text cell that is a plain number (`.5`, `1.5E+3`) is read as typed; any
 * other text keeps the old cleaning (digits and the first dot), unless it holds an exponent, a minus sign or a comma
 * that could be a decimal comma, which are refused (#180); thousands commas that can't be misread are dropped. Nothing
 * is rounded: an amount with more decimals than the token has, or more base units than `Number.MAX_SAFE_INTEGER` (the
 * payout planner's limit), is refused.
 */
export const readAmountCell = (cell: unknown, decimals: number): AmountCell => {
  let text: string
  if (typeof cell === 'number') {
    if (cell < 0) return { error: AMOUNT_NEGATIVE }
    if (!Number.isFinite(cell) || cell <= 0) return { error: AMOUNT_INVALID }
    text = String(cell)
  } else if (typeof cell !== 'string') {
    // a date, a boolean or an empty cell: never an amount (the old cleaning read a Date's digits)
    return { error: AMOUNT_INVALID }
  } else {
    const raw = cell.trim()
    if (DECIMAL.test(raw)) text = raw
    else if (HAS_EXPONENT.test(raw)) return { error: AMOUNT_INVALID }
    // a sign or a decimal comma would be cleaned away below (`-5` → 5, `1,5` → 15): refuse it instead (#180)
    else if (MINUS.test(raw)) return { error: AMOUNT_NEGATIVE }
    else {
      const number = raw.replace(/[^\d.,]/g, '')
      if (number.includes(',') && !(THOUSANDS.test(number) && (number.includes('.') || number.split(',').length > 2)))
        return { error: AMOUNT_DECIMAL_COMMA }
      text = number
        .replace(/,/g, '') // thousands separators
        .replace(/^\.*/g, '') // remove leading dots
        .replace(/\.{2,}/g, '.') // collapse multiple dots
        .replace(/(\..*)\./g, '$1') // keep only the first dot
    }
  }

  const m = DECIMAL.exec(text)
  if (!m || !(m[1] || m[2]) || !Number.isInteger(decimals) || decimals < 0) return { error: AMOUNT_INVALID }
  const [, int = '', frac = '', exp = '0'] = m
  const digits = (int + frac).replace(/^0+/, '')
  if (!digits) return { error: AMOUNT_INVALID }

  // the amount is digits × 10^(exp − frac.length) tokens; in base units, × 10^decimals
  const shift = decimals + Number(exp) - frac.length
  let units: bigint
  if (shift >= 0) {
    // past 16 digits it's beyond MAX_SAFE_INTEGER: refuse before building a huge BigInt
    if (digits.length + shift > 16) return { error: AMOUNT_TOO_LARGE }
    units = BigInt(digits) * 10n ** BigInt(shift)
  } else {
    // digits (no leading zeros) is below 10^digits.length, so a larger divisor always leaves it as the remainder
    if (-shift > digits.length) return { error: AMOUNT_TOO_PRECISE(decimals) }
    const divisor = 10n ** BigInt(-shift)
    if (BigInt(digits) % divisor !== 0n) return { error: AMOUNT_TOO_PRECISE(decimals) }
    units = BigInt(digits) / divisor
  }

  // the payout planner takes safe integers only: refuse here, on the row, rather than at the plan step
  if (units > MAX_SAFE) return { error: AMOUNT_TOO_LARGE }
  return { units: Number(units) }
}
