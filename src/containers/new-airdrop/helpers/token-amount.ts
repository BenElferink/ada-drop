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

/** What the amount field accepts: commas and a `%` are ignored, as before. */
export const cleanAmountText = (text: string) => text.replace('%', '').replaceAll(',', '')

/**
 * `floor(balance × percent / 100)` in integers: the float product can land beside the whole number and floor a unit
 * low (`100 * (29 / 100)` is `28.999…`). A balance that isn't a safe whole number keeps the old float rule.
 */
const percentOfBalance = (balanceOnChain: number, percent: number) =>
  Number.isSafeInteger(balanceOnChain) && balanceOnChain >= 0
    ? Number((BigInt(balanceOnChain) * BigInt(percent)) / 100n)
    : Math.floor(balanceOnChain * (percent / 100))

/**
 * The Choose Token step's amount rule, unchanged since the old build: Fixed is converted to chain units, floored and
 * held between 0 and the balance; Percent is floored to a whole percent between 0 and 100 and taken of the balance
 * exactly (#133).
 * `null` when the text isn't a number (the old step then kept the previous amount).
 */
export const toTokenAmount = (text: string, type: AmountType, decimals: number, balanceOnChain: number): TokenAmount | null => {
  let v = Number(cleanAmountText(text))
  if (isNaN(v)) return null

  if (type === AmountType.Fixed) v = toBaseUnits(cleanAmountText(text), decimals)
  v = Math.floor(v)

  if (type === AmountType.Fixed) {
    v = v < 0 ? 0 : v > balanceOnChain ? balanceOnChain : v
  } else {
    v = v < 0 ? 0 : v > 100 ? 100 : v
    v = percentOfBalance(balanceOnChain, v)
  }

  return { onChain: v, display: formatTokenAmountFromChain(v, decimals), decimals }
}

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
