import { describe, expect, it } from 'vitest'
import { AmountType, cleanAmountText, exactAmount, hasDecimalComma, toTokenAmount } from '../helpers/token-amount'
import { fixedQuickPick } from './quick-pick'

const PERCENTS = [25, 50, 100]
const DECIMALS = [0, 2, 6, 8]
const BALANCES = [0, 1, 3, 7, 999, 1_000_000, 987_654_321, 123_456_789_012, 900_000_000_000, Number.MAX_SAFE_INTEGER]

// a fixed pseudo-random sweep, so a failure always reproduces
const rng = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
const rand = rng(124)
const RANDOM_BALANCES = Array.from({ length: 500 }, () => Math.floor(rand() * 10 ** (1 + Math.floor(rand() * 15))))

describe('fixedQuickPick', () => {
  it('sends exactly what the same percent under "% of balance" sends', () => {
    for (const balance of [...BALANCES, ...RANDOM_BALANCES])
      for (const d of DECIMALS)
        for (const p of PERCENTS) {
          const percent = toTokenAmount(String(p), AmountType.Percent, d, balance)
          const { tokenAmount } = fixedQuickPick(p, d, balance)
          expect(tokenAmount, `${p}% of ${balance} at ${d} decimals`).toEqual(percent)
          // and that is exactly the share of the balance, floored to a whole unit (an oracle without floats)
          expect(tokenAmount.onChain).toBe(Number((BigInt(balance) * BigInt(p)) / 100n))
          expect(tokenAmount.decimals).toBe(d)
        }
  })

  it('shows that amount as a fixed number the field accepts, never above the balance', () => {
    for (const balance of [...BALANCES, ...RANDOM_BALANCES])
      for (const d of DECIMALS)
        for (const p of PERCENTS) {
          const { tokenAmount, text } = fixedQuickPick(p, d, balance)
          expect(text).toBe(String(exactAmount(tokenAmount.onChain, d)))
          expect(hasDecimalComma(text)).toBe(false)
          expect(isNaN(Number(cleanAmountText(text)))).toBe(false)
          // no "Capped at your balance" warning for Max
          expect(Number(text)).toBeLessThanOrEqual(exactAmount(balance, d))
        }
  })

  it('matches the worked examples', () => {
    // 123,456.789012 ADA
    expect(fixedQuickPick(25, 6, 123_456_789_012)).toEqual({ tokenAmount: { onChain: 30_864_197_253, display: 30_864, decimals: 6 }, text: '30864.197253' })
    expect(fixedQuickPick(50, 6, 123_456_789_012)).toEqual({ tokenAmount: { onChain: 61_728_394_506, display: 61_728, decimals: 6 }, text: '61728.394506' })
    expect(fixedQuickPick(100, 6, 123_456_789_012)).toEqual({ tokenAmount: { onChain: 123_456_789_012, display: 123_456, decimals: 6 }, text: '123456.789012' })
    // 7 units at 2 decimals: 25% floors to 1 unit
    expect(fixedQuickPick(25, 2, 7)).toEqual({ tokenAmount: { onChain: 1, display: 0, decimals: 2 }, text: '0.01' })
    expect(fixedQuickPick(50, 0, 3)).toEqual({ tokenAmount: { onChain: 1, display: 1, decimals: 0 }, text: '1' })
    expect(fixedQuickPick(100, 0, 0)).toEqual({ tokenAmount: { onChain: 0, display: 0, decimals: 0 }, text: '0' })
  })

  it('typing the shown number by hand sends the same amount in the worked examples', () => {
    for (const p of PERCENTS) {
      const { tokenAmount, text } = fixedQuickPick(p, 6, 123_456_789_012)
      expect(toTokenAmount(text, AmountType.Fixed, 6, 123_456_789_012)).toEqual(tokenAmount)
    }
  })
})
