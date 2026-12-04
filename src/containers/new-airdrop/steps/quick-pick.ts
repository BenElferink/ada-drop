import type { TokenAmount } from '@/@types'
import { AmountType, exactAmount, toTokenAmount } from '../helpers/token-amount'

/**
 * A 25% / 50% / Max quick pick while "Fixed" is selected: the amount is exactly what that percent under
 * "% of balance" sends, and the field shows it as a fixed number so the step can stay on Fixed.
 */
export const fixedQuickPick = (percent: number, decimals: number, balanceOnChain: number): { tokenAmount: TokenAmount; text: string } => {
  // a whole percent is always a number, so this is never null
  const tokenAmount = toTokenAmount(String(percent), AmountType.Percent, decimals, balanceOnChain) as TokenAmount
  return { tokenAmount, text: String(exactAmount(tokenAmount.onChain, decimals)) }
}
