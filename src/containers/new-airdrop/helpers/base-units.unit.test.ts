// #122: a typed amount becomes exactly that many base units. The old float conversion sent one unit less for some
// amounts (`0.29` with 2 decimals → 28); every amount that didn't drift converts exactly as before.
import { describe, expect, it } from 'vitest'
import type { Wallet } from '@/@types'
import { formatTokenAmountFromChain, formatTokenAmountToChain } from '@/functions'
import { toBaseUnits } from './base-units'
import { AmountType, hasDecimalComma, toTokenAmount } from './token-amount'
import { parseRecipientRows } from './recipient-rows'

/** The exact base units of a plain decimal text, by string math only (the test's own oracle). */
const exactUnits = (text: string, decimals: number) => {
  const [int, frac = ''] = text.split('.')
  return Number(BigInt(int + frac.padEnd(decimals, '0').slice(0, decimals)))
}

const DRIFTING: [string, number, number][] = [
  ['0.29', 2, 29],
  ['0.57', 2, 57],
  ['1.13', 2, 113],
  ['4.35', 2, 435],
  ['1.001', 3, 1001],
  ['0.000249', 6, 249],
  ['0.00000003', 8, 3],
]

describe('toBaseUnits', () => {
  it.each(DRIFTING)('%s with %i decimals is %i (the old conversion sent one less)', (text, decimals, units) => {
    expect(formatTokenAmountToChain(Number(text), decimals)).toBe(units - 1)
    expect(toBaseUnits(Number(text), decimals)).toBe(units)
  })

  it('1.1 with 6 decimals is 1,100,000', () => expect(toBaseUnits(1.1, 6)).toBe(1_100_000))

  it.each([0, 1, 7, 100, 1000, 123_456, 45_000_000_000])('whole number %i', (n) => {
    for (const decimals of [0, 2, 6, 8]) expect(toBaseUnits(n, decimals)).toBe(n * 10 ** decimals)
  })

  it('floors digits past the token decimals', () => {
    expect(toBaseUnits(1.9999999, 6)).toBe(1_999_999)
    expect(toBaseUnits(0.0000015, 6)).toBe(1)
    expect(toBaseUnits(0.0000001, 6)).toBe(0)
    expect(toBaseUnits(3.333333333, 6)).toBe(3_333_333)
    expect(toBaseUnits(2.5, 0)).toBe(2)
  })

  it('reads exponent forms', () => {
    expect(toBaseUnits(1e3, 2)).toBe(100_000)
    expect(toBaseUnits(1e-7, 8)).toBe(10)
    expect(toBaseUnits(2.9e-7, 9)).toBe(290)
  })

  it('floors negative amounts toward −∞, like Math.floor', () => {
    expect(toBaseUnits(-5, 6)).toBe(-5_000_000)
    expect(toBaseUnits(-0.29, 2)).toBe(-29)
    expect(toBaseUnits(-0.0000015, 6)).toBe(-2)
  })

  it('keeps the old result where exact math cannot apply', () => {
    expect(toBaseUnits(0, 6)).toBe(0)
    expect(toBaseUnits(-0, 6)).toBe(formatTokenAmountToChain(-0, 6))
    expect(toBaseUnits(Infinity, 6)).toBe(Infinity)
    expect(toBaseUnits(NaN, 6)).toBe(formatTokenAmountToChain(NaN, 6))
    // more base units than a JS number holds exactly
    expect(toBaseUnits(1e21, 6)).toBe(formatTokenAmountToChain(1e21, 6))
    expect(toBaseUnits(123_456_789_012, 6)).toBe(formatTokenAmountToChain(123_456_789_012, 6))
  })

  it('handles the largest decimals a token can have (255)', () => {
    expect(toBaseUnits(1, 255)).toBe(formatTokenAmountToChain(1, 255))
    expect(toBaseUnits(1e-250, 255)).toBe(100_000)
    expect(toBaseUnits(2.9e-254, 255)).toBe(29)
    expect(toBaseUnits(0.29, 15)).toBe(290_000_000_000_000)
  })

  it('every random amount is exact, and equal to the old result or one unit more', () => {
    let seed = 122
    const rand = () => (seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0) / 2 ** 32
    let drifted = 0
    const wrong: string[] = []
    for (const decimals of [0, 1, 2, 3, 4, 6, 8]) {
      for (let k = 0; k < 20_000; k++) {
        const units = Math.floor(rand() * 10 ** Math.min(12, decimals + 6))
        const text = (units / 10 ** decimals).toFixed(decimals)
        const now = toBaseUnits(Number(text), decimals)
        const old = formatTokenAmountToChain(Number(text), decimals)
        if (now !== exactUnits(text, decimals) || (now !== old && now !== old + 1)) wrong.push(`${text}/${decimals}: ${old} → ${now}`)
        if (now !== old) drifted++
      }
    }
    expect(wrong).toEqual([])
    expect(drifted).toBeGreaterThan(0)
  })
})

describe('Choose Token: toTokenAmount', () => {
  const BAL = 10 ** 15

  it.each(DRIFTING)('Fixed %s with %i decimals sends %i', (text, decimals, units) => {
    expect(toTokenAmount(text, AmountType.Fixed, decimals, BAL)).toEqual({ onChain: units, display: formatTokenAmountFromChain(units, decimals), decimals })
  })

  it('1.1 with 6 decimals sends 1,100,000', () => expect(toTokenAmount('1.1', AmountType.Fixed, 6, BAL)?.onChain).toBe(1_100_000))

  it('whole numbers', () => {
    expect(toTokenAmount('7', AmountType.Fixed, 6, BAL)?.onChain).toBe(7_000_000)
    expect(toTokenAmount('100', AmountType.Fixed, 0, BAL)?.onChain).toBe(100)
  })

  it('thousands separators keep the #109 comma rules', () => {
    expect(toTokenAmount('1,000,000', AmountType.Fixed, 6, BAL)?.onChain).toBe(1_000_000_000_000)
    expect(toTokenAmount('12,345.67', AmountType.Fixed, 2, BAL)?.onChain).toBe(1_234_567)
    expect(toTokenAmount('1,000.29', AmountType.Fixed, 2, BAL)?.onChain).toBe(100_029)
    expect(hasDecimalComma('1,000.29')).toBe(false)
    expect(hasDecimalComma('0,29')).toBe(true)
  })

  it('the maximum decimals', () => {
    expect(toTokenAmount('0.29', AmountType.Fixed, 15, BAL)?.onChain).toBe(290_000_000_000_000)
    // past what a number holds: capped to the balance, as before
    expect(toTokenAmount('1', AmountType.Fixed, 255, BAL)?.onChain).toBe(BAL)
  })

  it('is still capped between 0 and the balance', () => {
    expect(toTokenAmount('0.29', AmountType.Fixed, 2, 20)?.onChain).toBe(20)
    expect(toTokenAmount('-0.29', AmountType.Fixed, 2, BAL)?.onChain).toBe(0)
  })

  it('Percent keeps its floors, unchanged', () => {
    // the old rule: a whole percent, floored, then floored again as a share of the balance
    const old = (text: string, balance: number) => Math.floor(balance * (Math.min(100, Math.max(0, Math.floor(Number(text)))) / 100))
    for (const [text, balance] of [['25', 100], ['0.29', 100], ['57.9', 1000], ['33', 10], ['29', 100], ['100', 5_000_000], ['-5', 100]] as const)
      expect(toTokenAmount(text, AmountType.Percent, 2, balance)?.onChain, text).toBe(old(text, balance))
    expect(toTokenAmount('57.9', AmountType.Percent, 2, 1000)?.onChain).toBe(570)
    // still the old float floor (29% of 100 → 28): out of #122's scope, which is amounts typed in tokens
    expect(toTokenAmount('29', AmountType.Percent, 2, 100)?.onChain).toBe(28)
  })
})

describe('Custom List: parseRecipientRows amounts', () => {
  const getWallet = async (id: string): Promise<Wallet> =>
    ({ stakeKey: `stake1u${id.padStart(52, '0')}`, addresses: [{ address: `addr1q${id.padStart(92, '0')}`, isScript: false }] }) as Wallet
  const payouts = async (amounts: unknown[], decimals: number) => {
    const rows = amounts.map((Amount, i) => ({ Amount, Wallet: String(i + 1) }))
    const { recipients } = await parseRecipientRows(rows, decimals, { getWallet })
    return Object.fromEntries(recipients.map((r) => [Number(r.stakeKey.slice(7)), r.payout]))
  }

  it('drifting amounts are exact, as text or as number cells', async () => {
    expect(await payouts(['0.29', 0.57, '1.13', 4.35], 2)).toEqual({ 1: 29, 2: 57, 3: 113, 4: 435 })
    expect(await payouts(['1.1'], 6)).toEqual({ 1: 1_100_000 })
  })

  it('keeps the old cleaning: digits and the first dot', async () => {
    expect(await payouts(['₳1,000.29', '0.2.9', '..29', '0..29', '12 345', '$0.57 ADA'], 2)).toEqual({ 1: 100_029, 2: 29, 3: 2900, 4: 29, 5: 1_234_500, 6: 57 })
    // a number cell in exponent form loses its `e-`, as before
    expect(await payouts([1e-7], 0)).toEqual({ 1: 17 })
  })

  it('whole numbers and the maximum decimals', async () => {
    expect(await payouts([5, '7'], 0)).toEqual({ 1: 5, 2: 7 })
    expect(await payouts(['0.29'], 15)).toEqual({ 1: 290_000_000_000_000 })
    expect(await payouts(['1'], 255)).toEqual({ 1: formatTokenAmountToChain(1, 255) })
  })
})
