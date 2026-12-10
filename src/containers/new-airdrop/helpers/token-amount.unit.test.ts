import { describe, expect, it } from 'vitest'
import { AmountType, hasExtraPercentDecimals, percentOfToHundredths, percentText, toTokenAmount } from './token-amount'

/** The exact rule: floor(balance × hundredths of a percent / 10,000) in integers. */
const exact = (balance: number | bigint, hundredths: number) => (BigInt(balance) * BigInt(hundredths)) / 10_000n
const percent = (text: string, balance: number, decimals = 0) => toTokenAmount(text, AmountType.Percent, decimals, balance)?.onChain

describe('#133 Percent amounts are exact base units', () => {
  it('29% of 100 base units sends 29 (the float product floored to 28)', () => {
    expect(Math.floor(100 * (29 / 100))).toBe(28)
    expect(percent('29', 100)).toBe(29)
  })

  it('every whole percent of every balance is floor(balance × p / 100)', () => {
    const balances = [0, 1, 3, 7, 99, 100, 999, 1_000, 12_345, 5_000_000, 123_456_789_012, Number.MAX_SAFE_INTEGER]
    for (const balance of balances)
      for (let p = 0; p <= 100; p++) expect(percent(String(p), balance, 6), `${p}% of ${balance}`).toBe(Number(exact(balance, p * 100)))
  })

  it('fractional percents are taken exactly, to 0.01%', () => {
    // the old step floored the percent first: 12.5% of 1,000 sent 120
    expect(percent('12.5', 1_000)).toBe(125)
    expect(percent('12.5%', 5_000_001)).toBe(625_000)
    expect(percent('0.01', 1_000_000)).toBe(100)
    expect(percent('0.01', 9_999)).toBe(0)
    expect(percent('33.33', 1_000_000)).toBe(333_300)
    expect(percent('99.99', 10_000)).toBe(9_999)
    expect(percent('0.57', 100_000)).toBe(570)
    expect(percent('12.50', 1_000)).toBe(125)
    expect(percent('5e-1', 1_000)).toBe(5)
    expect(percent('1,000', 1_000)).toBe(1_000)
  })

  it('100% sends the whole balance, and the percent is held between 0 and 100', () => {
    for (const balance of [1, 7, 5_000_001, Number.MAX_SAFE_INTEGER]) {
      expect(percent('100', balance)).toBe(balance)
      expect(percent('100.00', balance)).toBe(balance)
      expect(percent('150', balance)).toBe(balance)
      expect(percent('1e3', balance)).toBe(balance)
      expect(percent('Infinity', balance)).toBe(balance)
      expect(percent('-5', balance)).toBe(0)
      expect(percent('-0.5', balance)).toBe(0)
      expect(percent('-Infinity', balance)).toBe(0)
    }
    expect(toTokenAmount('abc', AmountType.Percent, 0, 300)).toBeNull()
    expect(percent('', 300)).toBe(0)
  })

  it('the quick picks (25%, 50%, Max) are unchanged', () => {
    expect(percent('25', 5_000_001)).toBe(1_250_000)
    expect(percent('50%', 5_000_001)).toBe(2_500_000)
    expect(percent('100', 5_000_001)).toBe(5_000_001)
  })

  it('splits a token with decimals to the exact unit: 7% of 1.00 (2 decimals) is 0.07', () => {
    expect(toTokenAmount('7', AmountType.Percent, 2, 100)).toEqual({ onChain: 7, display: 0, decimals: 2 })
    // 57% of 100: 100 * 0.57 is 56.99999999999999 in floating point
    expect(percent('57', 100, 2)).toBe(57)
  })

  it('a balance above 2^53 (a token with a large supply) gets the nearest number to the exact share, never above the balance', () => {
    const big = 2 ** 60
    expect(percent('12.5', big)).toBe(2 ** 57)
    expect(percent('0.01', big)).toBe(Number(exact(big, 1)))
    expect(percent('0.01', big)).toBe(115_292_150_460_684)
    expect(percent('100', big)).toBe(big)
    for (const p of ['0.01', '1', '12.5', '33.33', '99.99']) {
      const got = percent(p, big)!
      expect(got, p).toBeLessThanOrEqual(big)
      // the exact share rounded to a JS number: off by at most half a step between numbers near 2^60 (128 / 2)
      const diff = BigInt(got) - exact(big, Math.round(Number(p) * 100))
      expect(diff < 0n ? -diff : diff, p).toBeLessThanOrEqual(64n)
    }
  })

  it('a balance that is not a whole number keeps the old float rule', () => {
    for (const balance of [100.5, -100])
      for (const p of [0, 29, 57, 100]) expect(percent(String(p), balance), `${p}% of ${balance}`).toBe(Math.floor(balance * (p / 100)))
  })
})

describe('#133 percent text', () => {
  it('more than 2 decimals is flagged, so the step asks for a fix instead of dropping them', () => {
    for (const text of ['12.345', '0.001', '33.333', '1e-3', '99.999%', '0.0001', '99.9999999999999999999'])
      expect(hasExtraPercentDecimals(text), text).toBe(true)
    for (const text of ['12.5', '12.50', '12.500000', '0.01', '100', '100.001', '150.555', '-0.001', '0', '1e-2', '5e-1', '', 'abc', '%', '.', '1.', '1,000', '0x1d'])
      expect(hasExtraPercentDecimals(text), text).toBe(false)
  })

  it('shows the percent the amount is taken at', () => {
    expect(percentText('12.50')).toBe('12.5')
    expect(percentText('0.01')).toBe('0.01')
    expect(percentText('150')).toBe('100')
    expect(percentText('-5')).toBe('0')
    expect(percentText('29%')).toBe('29')
    // every `%` is ignored like every comma (code scanning 23); `25%%` used to read as not a number
    expect(percentText('25%%')).toBe('25')
    expect(toTokenAmount('25%%', AmountType.Percent, 0, 1000)).toEqual(toTokenAmount('25', AmountType.Percent, 0, 1000))
    expect(toTokenAmount('1,000%%', AmountType.Fixed, 0, 5000)).toEqual(toTokenAmount('1000', AmountType.Fixed, 0, 5000))
  })

  it('a fixed amount is shown as a percent to 0.01% on switching', () => {
    expect(percentOfToHundredths(125, 1_000)).toBe(12.5)
    expect(percentOfToHundredths(1, 3)).toBe(33.33)
    expect(percentOfToHundredths(1, 1_000_000)).toBe(0)
    expect(percentOfToHundredths(5, 0)).toBe(0)
  })
})
