import { describe, expect, it } from 'vitest'
import { AmountType, toTokenAmount } from './token-amount'

/** The exact rule: floor(balance × p / 100) in integers. */
const exact = (balance: number, p: number) => Number((BigInt(balance) * BigInt(p)) / 100n)

describe('#133 Percent amounts are exact base units', () => {
  it('29% of 100 base units sends 29 (the float product floored to 28)', () => {
    expect(Math.floor(100 * (29 / 100))).toBe(28)
    expect(toTokenAmount('29', AmountType.Percent, 0, 100)?.onChain).toBe(29)
  })

  it('every whole percent of every balance is floor(balance × p / 100)', () => {
    const balances = [0, 1, 3, 7, 99, 100, 999, 1_000, 12_345, 5_000_000, 123_456_789_012, Number.MAX_SAFE_INTEGER]
    for (const balance of balances)
      for (let p = 0; p <= 100; p++) {
        const got = toTokenAmount(String(p), AmountType.Percent, 6, balance)?.onChain
        expect(got, `${p}% of ${balance}`).toBe(exact(balance, p))
      }
  })

  it('the quick picks (25%, 50%, Max) and clamping are unchanged', () => {
    expect(toTokenAmount('25', AmountType.Percent, 6, 5_000_001)?.onChain).toBe(1_250_000)
    expect(toTokenAmount('50%', AmountType.Percent, 6, 5_000_001)?.onChain).toBe(2_500_000)
    expect(toTokenAmount('100', AmountType.Percent, 6, 5_000_001)?.onChain).toBe(5_000_001)
    expect(toTokenAmount('150', AmountType.Percent, 6, 300)?.onChain).toBe(300)
    expect(toTokenAmount('-5', AmountType.Percent, 6, 300)?.onChain).toBe(0)
    expect(toTokenAmount('29.9', AmountType.Percent, 0, 100)?.onChain).toBe(29)
    expect(toTokenAmount('abc', AmountType.Percent, 6, 300)).toBeNull()
  })

  it('splits a token with decimals to the exact unit: 7% of 1.00 (2 decimals) is 0.07', () => {
    expect(toTokenAmount('7', AmountType.Percent, 2, 100)).toEqual({ onChain: 7, display: 0, decimals: 2 })
    // 57% of 100: 100 * 0.57 is 56.99999999999999 in floating point
    expect(toTokenAmount('57', AmountType.Percent, 2, 100)?.onChain).toBe(57)
  })

  it('a balance that is not a safe whole number keeps the old float rule', () => {
    const old = (balance: number, p: number) => Math.floor(balance * (p / 100))
    for (const balance of [100.5, -100, 2 ** 53 + 2])
      for (const p of [0, 29, 57, 100]) expect(toTokenAmount(String(p), AmountType.Percent, 0, balance)?.onChain, `${p}% of ${balance}`).toBe(old(balance, p))
  })
})
