// #122: a typed amount becomes exactly that many base units. The old float conversion sent one unit less for some
// amounts (`0.29` with 2 decimals → 28), or past 2^52 base units sometimes one more; every amount it got right
// converts exactly as before.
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
    expect(toBaseUnits(text, decimals)).toBe(units)
    // a number cell gives the same
    expect(toBaseUnits(Number(text), decimals)).toBe(units)
  })

  it('1.1 with 6 decimals is 1,100,000', () => expect(toBaseUnits('1.1', 6)).toBe(1_100_000))

  it.each([0, 1, 7, 100, 1000, 123_456, 45_000_000_000])('whole number %i', (n) => {
    for (const decimals of [0, 2, 6, 8]) expect(toBaseUnits(String(n), decimals)).toBe(n * 10 ** decimals)
  })

  it('floors digits past the token decimals', () => {
    expect(toBaseUnits('1.9999999', 6)).toBe(1_999_999)
    expect(toBaseUnits('0.0000015', 6)).toBe(1)
    expect(toBaseUnits('0.0000001', 6)).toBe(0)
    expect(toBaseUnits('3.333333333', 6)).toBe(3_333_333)
    expect(toBaseUnits('2.5', 0)).toBe(2)
  })

  it('reads the typed digits, not the float Number() rounds them to (16+ significant digits)', () => {
    // the old conversion got these right; reading String(Number(text)) would send one unit more
    expect(toBaseUnits('43.690070484622148', 14)).toBe(4_369_007_048_462_214)
    expect(toBaseUnits('9528521136.7984795', 5)).toBe(952_852_113_679_847)
    expect(toBaseUnits('0.28999999999999999', 2)).toBe(28)
    // Number() rounds this up to 0.3, and the old conversion sent 30
    expect(formatTokenAmountToChain('0.2999999999999999999', 2)).toBe(30)
    expect(toBaseUnits('0.2999999999999999999', 2)).toBe(29)
  })

  it('above 2^52 base units, sends the typed amount where the old float product rounded one unit up', () => {
    expect(formatTokenAmountToChain('8648200920.03', 6)).toBe(8_648_200_920_030_001)
    expect(toBaseUnits('8648200920.03', 6)).toBe(8_648_200_920_030_000)
    expect(toBaseUnits('8.101', 15)).toBe(8_101_000_000_000_000)
    expect(toBaseUnits('0.00008', 20)).toBe(8_000_000_000_000_000)
  })

  it('reads every form Number() reads', () => {
    expect(toBaseUnits('1e3', 2)).toBe(100_000)
    expect(toBaseUnits('1E-7', 8)).toBe(10)
    expect(toBaseUnits('2.9e-7', 9)).toBe(290)
    expect(toBaseUnits(1e-7, 8)).toBe(10)
    expect(toBaseUnits('  7 ', 2)).toBe(700)
    expect(toBaseUnits('+.29', 2)).toBe(29)
    expect(toBaseUnits('5.', 2)).toBe(500)
    expect(toBaseUnits('00012.30', 2)).toBe(1230)
    // hex: the value Number() reads
    expect(toBaseUnits('0x10', 2)).toBe(1600)
  })

  it('floors negative amounts toward −∞, like Math.floor', () => {
    expect(toBaseUnits('-5', 6)).toBe(-5_000_000)
    expect(toBaseUnits('-0.29', 2)).toBe(-29)
    expect(toBaseUnits('-0.0000015', 6)).toBe(-2)
    expect(toBaseUnits('-1e-30', 6)).toBe(-1)
  })

  it('keeps the old result where exact math cannot apply', () => {
    for (const a of ['', '0', '-0', '0.000', 0, -0, 'Infinity', Infinity, NaN, '1e400', '1e999999999', '1e-999999999'] as const)
      expect(toBaseUnits(a, 6), String(a)).toBe(formatTokenAmountToChain(Number(a), 6))
    // more base units than a JS number holds exactly
    expect(toBaseUnits('1e21', 6)).toBe(formatTokenAmountToChain(1e21, 6))
    expect(toBaseUnits('123456789012', 6)).toBe(formatTokenAmountToChain(123456789012, 6))
    // never a new -0
    for (const a of ['-0', '-0.0', ' -0 ', '-.0', '-0e5', '-1e-400']) expect(Object.is(toBaseUnits(a, 6), 0), a).toBe(true)
    expect(Object.is(toTokenAmount('-0', AmountType.Fixed, 6, 100)?.onChain, 0)).toBe(true)
    // decimals that aren't a whole number
    for (const d of [undefined, null] as unknown as number[]) expect(toBaseUnits('0.29', d)).toBe(formatTokenAmountToChain('0.29', d))
    // the old conversion throws on these (an invalid array length), and so does this
    for (const d of [NaN, -1, 1.5]) {
      expect(() => formatTokenAmountToChain('0.29', d)).toThrow(RangeError)
      expect(() => toBaseUnits('0.29', d)).toThrow(RangeError)
    }
  })

  it('handles the largest decimals a token can have (255)', () => {
    expect(toBaseUnits('1', 255)).toBe(formatTokenAmountToChain('1', 255))
    expect(toBaseUnits('1e-250', 255)).toBe(100_000)
    expect(toBaseUnits('2.9e-254', 255)).toBe(29)
    expect(toBaseUnits('0.29', 15)).toBe(290_000_000_000_000)
  })

  it('every random typed amount is exact, and unchanged wherever the old result was already exact', () => {
    let seed = 122
    const rand = () => (seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0) / 2 ** 32
    const digits = (n: number) => Array.from({ length: n }, () => Math.floor(rand() * 10)).join('')
    const drifted = { down: 0, up: 0 }
    const wrong: string[] = []
    for (const decimals of [0, 1, 2, 3, 4, 6, 8, 15]) {
      for (let k = 0; k < 20_000; k++) {
        // up to 16 whole digits of base units, typed with up to 4 digits past the token's decimals
        const intLen = Math.floor(rand() * Math.max(1, 17 - decimals))
        const text = `${digits(intLen) || '0'}.${digits(decimals + Math.floor(rand() * 5))}`
        const exact = exactUnits(text, decimals)
        if (exact > Number.MAX_SAFE_INTEGER || exact === 0) continue
        const now = toBaseUnits(text, decimals)
        const old = formatTokenAmountToChain(text, decimals)
        if (now !== exact) wrong.push(`${text}/${decimals}: ${old} → ${now}, typed ${exact}`)
        if (old < exact) drifted.down++
        if (old > exact) drifted.up++
      }
    }
    expect(wrong).toEqual([])
    expect(drifted.down).toBeGreaterThan(0)
  })
})

describe('Choose Token: toTokenAmount', () => {
  const BAL = 10 ** 15

  it.each(DRIFTING)('Fixed %s with %i decimals sends %i', (text, decimals, units) => {
    expect(toTokenAmount(text, AmountType.Fixed, decimals, BAL)).toEqual({ onChain: units, display: formatTokenAmountFromChain(units, decimals), decimals })
  })

  it('1.1 with 6 decimals sends 1,100,000', () => expect(toTokenAmount('1.1', AmountType.Fixed, 6, BAL)?.onChain).toBe(1_100_000))

  it('reads the digits as typed, past what a float holds', () => {
    expect(toTokenAmount('0.28999999999999999', AmountType.Fixed, 2, BAL)?.onChain).toBe(28)
    expect(toTokenAmount('0.2999999999999999999', AmountType.Fixed, 2, BAL)?.onChain).toBe(29)
  })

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

  it('Percent keeps its floors for whole percents where the old float product was exact', () => {
    // the old rule: a whole percent, floored, then floored again as a share of the balance
    const old = (text: string, balance: number) => Math.floor(balance * (Math.min(100, Math.max(0, Math.floor(Number(text)))) / 100))
    for (const [text, balance] of [['25', 100], ['33', 10], ['100', 5_000_000], ['-5', 100]] as const)
      expect(toTokenAmount(text, AmountType.Percent, 2, balance)?.onChain, text).toBe(old(text, balance))
    // #133: 29% of 100 was 28 (the float product is 28.999…); it is now exactly 29
    expect(old('29', 100)).toBe(28)
    expect(toTokenAmount('29', AmountType.Percent, 2, 100)?.onChain).toBe(29)
    // #133: a fractional percent is no longer floored to a whole one first (57.9% of 1,000 was 570)
    expect(old('57.9', 1000)).toBe(570)
    expect(toTokenAmount('57.9', AmountType.Percent, 2, 1000)?.onChain).toBe(579)
    expect(toTokenAmount('0.29', AmountType.Percent, 2, 100)?.onChain).toBe(0)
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
    // #132: digits past the token's decimals are refused, not floored
    expect(await payouts(['0.28999999999999999', '0.2999999999999999999', '0.290'], 2)).toEqual({ 3: 29 })
  })

  it('keeps the old cleaning: digits and the first dot', async () => {
    expect(await payouts(['₳1,000.29', '0.2.9', '..29', '0..29', '12 345', '$0.57 ADA'], 2)).toEqual({ 1: 100_029, 2: 29, 3: 2900, 4: 29, 5: 1_234_500, 6: 57 })
    // #132: a number cell in exponent form is read as its value; with 0 decimals 1e-7 is refused, not paid 17 tokens
    expect(await payouts([1e-7], 8)).toEqual({ 1: 10 })
    expect(await payouts([1e-7], 0)).toEqual({})
  })

  it('whole numbers and the maximum decimals', async () => {
    expect(await payouts([5, '7'], 0)).toEqual({ 1: 5, 2: 7 })
    expect(await payouts(['0.29'], 15)).toEqual({ 1: 290_000_000_000_000 })
    // #132: past a safe integer of base units it's refused (the payout planner takes safe integers only)
    expect(await payouts(['1'], 255)).toEqual({})
  })
})
