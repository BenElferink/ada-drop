import { MIN_LOVELACES_PER_UTXO, MIN_LOVELACES_PER_WALLET } from '@/constants'
import type { TokenAmount } from '@/@types'
import { formatTokenAmountFromChain } from '@/functions'
import { toBaseUnits } from './base-units'

export enum AmountType {
  Fixed = 'FIXED',
  Percent = 'PERCENT',
}

/**
 * A comma that isn't a thousands separator (`1,5`, `0,25`): a decimal comma, which the old rule would read as `15`.
 * The step asks for a dot instead of sending ten times the amount.
 */
export const hasDecimalComma = (text: string) => /,(?!\d{3}(?!\d))/.test(text)

/** What the amount field accepts: commas and `%` signs are ignored, wherever they are. */
export const cleanAmountText = (text: string) => text.replaceAll('%', '').replaceAll(',', '')

/** A percent is read to 0.01%: 12.5% is 1250 hundredths of a percent, 100% is 10,000. */
export const PERCENT_DECIMALS = 2
const HUNDREDTHS_IN_FULL = 100 * 10 ** PERCENT_DECIMALS

/** A plain decimal as typed (`12.5`, `.5`, `1e-2`); other text `Number` reads (hex) has no decimals to check. */
const PLAIN_DECIMAL = /^[+-]?(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i

/**
 * True when a percent between 0 and 100 has more than 2 decimals (`12.345`, `1e-3`): the step asks for at most 2
 * instead of dropping the rest. Values outside 0–100 are held at 0 or 100 anyway, and text that isn't a number is
 * caught as such.
 */
export const hasExtraPercentDecimals = (text: string) => {
  const clean = cleanAmountText(text).trim()
  // the range from the exact digits: `Number` rounds 99.99999999999999999 to 100
  if (!(Number(clean) > 0) || toBaseUnits(clean, PERCENT_DECIMALS) >= HUNDREDTHS_IN_FULL) return false
  const m = PLAIN_DECIMAL.exec(clean)
  if (!m) return false
  const [, int = '', frac = '', exp = '0'] = m
  // the value is (int + frac) × 10^(exp − frac.length): in hundredths it's whole when the digits shifted out are zeros
  const dropped = PERCENT_DECIMALS + Number(exp) - frac.length
  if (dropped >= 0) return false
  return !/^0*$/.test((int + frac).padStart(-dropped, '0').slice(dropped))
}

/** The typed percent in hundredths of a percent, floored and held between 0 and 10,000 (100%). */
const percentHundredths = (clean: string) => {
  const h = toBaseUnits(clean, PERCENT_DECIMALS)
  return h > 0 ? Math.min(h, HUNDREDTHS_IN_FULL) : 0
}

/**
 * `floor(balance × hundredths / 10,000)` in integers: the float product can land beside the whole number and floor a
 * unit low (`100 * (29 / 100)` is `28.999…`). A balance above 2^53 comes from the chain already rounded to a JS
 * number; its share is the nearest number to the exact floor, never more than the balance. A balance that isn't a
 * whole number keeps the old float rule.
 */
const shareOfBalance = (balanceOnChain: number, hundredths: number) =>
  Number.isInteger(balanceOnChain) && balanceOnChain >= 0
    ? Number((BigInt(balanceOnChain) * BigInt(hundredths)) / BigInt(HUNDREDTHS_IN_FULL))
    : Math.floor(balanceOnChain * (hundredths / HUNDREDTHS_IN_FULL))

/**
 * The Choose Token step's amount rule: Fixed is converted to chain units, floored and held between 0 and the balance,
 * unchanged since the old build. Percent is read to 0.01% (floored), held between 0 and 100 and taken of the balance
 * exactly (#133); the old build floored it to a whole percent, so 12.5% sent 12%.
 * `null` when the text isn't a number (the old step then kept the previous amount).
 */
export const toTokenAmount = (text: string, type: AmountType, decimals: number, balanceOnChain: number): TokenAmount | null => {
  const clean = cleanAmountText(text)
  if (isNaN(Number(clean))) return null

  let v: number
  if (type === AmountType.Fixed) {
    v = Math.floor(toBaseUnits(clean, decimals))
    v = v < 0 ? 0 : v > balanceOnChain ? balanceOnChain : v
  } else {
    v = shareOfBalance(balanceOnChain, percentHundredths(clean))
  }

  return { onChain: v, display: formatTokenAmountFromChain(v, decimals), decimals }
}

/** The percent a Percent amount is taken at, as the field shows it: `'12.5'` for 12.50, `'100'` for 150. */
export const percentText = (text: string) => String(percentHundredths(cleanAmountText(text)) / 10 ** PERCENT_DECIMALS)

/** The amount as a share of the balance, rounded to 0.01%: what the field shows on switching from Fixed. */
export const percentOfToHundredths = (onChain: number, balanceOnChain: number) =>
  balanceOnChain ? Math.round((HUNDREDTHS_IN_FULL * onChain) / balanceOnChain) / 10 ** PERCENT_DECIMALS : 0

/** The exact amount in whole tokens (display is floored), e.g. 1.5 for 1,500,000 lovelace. */
export const exactAmount = (onChain: number, decimals: number) => formatTokenAmountFromChain(onChain, decimals, false)

/** The amount as a share of the balance, rounded to a whole percent. */
export const percentOf = (onChain: number, balanceOnChain: number) => (balanceOnChain ? Math.round((100 * onChain) / balanceOnChain) : 0)

/**
 * How many wallets the creator's ADA can reach: each output needs ₳1 (ADA airdrops) or ₳1.2 beside a token.
 * The same rule as `verifyMinRequiredAda`, which the payout step checks again with the real recipients and fees.
 */
export const maxRecipientsFor = (ownedLovelaces: number, isLovelace: boolean) =>
  Math.floor(ownedLovelaces / (isLovelace ? MIN_LOVELACES_PER_WALLET : MIN_LOVELACES_PER_UTXO))
