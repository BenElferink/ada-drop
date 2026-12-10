// #132: a Custom List amount cell is read exactly, or refused with the reason; it is never rounded.
import { describe, expect, it } from 'vitest'
import { AMOUNT_DECIMAL_COMMA, AMOUNT_DOTS, AMOUNT_INVALID, AMOUNT_NEGATIVE, AMOUNT_TOO_LARGE, AMOUNT_TOO_PRECISE, readAmountCell } from './amount-cell'

const units = (cell: unknown, decimals: number) => readAmountCell(cell, decimals).units
const error = (cell: unknown, decimals: number) => readAmountCell(cell, decimals).error

describe('readAmountCell', () => {
  it('reads number cells from their value, in either form', () => {
    expect(units(1e-7, 8)).toBe(10)
    expect(units(2.5e-7, 8)).toBe(25)
    expect(units(1e6, 6)).toBe(1e12)
    expect(units(1.5e3, 0)).toBe(1500)
    expect(units(0.29, 2)).toBe(29)
    expect(units(4.35, 2)).toBe(435)
  })

  it('reads text in exponent form as that number', () => {
    for (const [text, decimals, want] of [
      ['1e6', 0, 1e6],
      ['1E6', 2, 1e8],
      ['1.5E+3', 0, 1500],
      ['1.5e3', 1, 15000],
      ['+2.5e-1', 2, 25],
      ['.5e1', 0, 5],
      ['5.e0', 0, 5],
      [' 1e-7 ', 7, 1],
    ] as const)
      expect(units(text, decimals), text).toBe(want)
  })

  it('accepts trailing zeros past the decimals, refuses any other digit there', () => {
    expect(units('1.500', 2)).toBe(150)
    expect(units('1.5e-2', 3)).toBe(15)
    expect(error('1.505', 2)).toBe(AMOUNT_TOO_PRECISE(2))
    expect(error('0.5', 0)).toBe(AMOUNT_TOO_PRECISE(0))
    expect(error(1e-7, 6)).toBe(AMOUNT_TOO_PRECISE(6))
    expect(error('1e-999999999', 6)).toBe(AMOUNT_TOO_PRECISE(6))
    expect(error('0.28999999999999999', 2)).toBe(AMOUNT_TOO_PRECISE(2))
    expect(AMOUNT_TOO_PRECISE(0)).toBe('Amount has decimals, but this token has none: round it in the sheet')
    // a formula result such as =0.1+0.2 is refused too, rather than floored
    expect(error(0.1 + 0.2, 6)).toBe(AMOUNT_TOO_PRECISE(6))
    expect(AMOUNT_TOO_PRECISE(6)).toBe("Amount has more than 6 decimals, this token's maximum: round it in the sheet")
  })

  it('refuses more base units than a safe integer', () => {
    expect(units(Number.MAX_SAFE_INTEGER, 0)).toBe(Number.MAX_SAFE_INTEGER)
    expect(units('9007199254.740991', 6)).toBe(Number.MAX_SAFE_INTEGER)
    expect(error('9007199254740992', 0)).toBe(AMOUNT_TOO_LARGE)
    expect(error(1e21, 0)).toBe(AMOUNT_TOO_LARGE)
    expect(error('1e999999999', 0)).toBe(AMOUNT_TOO_LARGE)
    expect(error('1', 255)).toBe(AMOUNT_TOO_LARGE)
  })

  it('refuses zero, negative, non-finite and non-numbers', () => {
    for (const cell of [0, -0, NaN, Infinity, '', '0', '0.000', '0e5', 'abc', 'e5', '.', '.e5', null, undefined, true, new Date(2026, 0, 1), {}, [5]])
      expect(error(cell, 6), String(cell)).toBe(AMOUNT_INVALID)
  })

  it('refuses an exponent mixed with other text instead of dropping the e', () => {
    for (const text of ['2e6 ADA', '₳1.5E+3', '1.5 E 3', '1,5e3', '1E−7', '1e - 7', '1e+ 3', '1e –7', '1e(-7)', '1e--7', '1e\u200b-7', '1e‐7']) expect(error(text, 0), text).toBe(AMOUNT_INVALID)
  })

  it('refuses decimals that are not a whole number', () => {
    expect(error('1', 1.5)).toBe(AMOUNT_INVALID)
    expect(error('1', -1)).toBe(AMOUNT_INVALID)
  })

  it('reads the number inside text: currency and words around it, thousands separators that cannot be misread', () => {
    for (const [text, want] of [
      ['₳1,000.29', 100_029],
      ['1,000,000', 100_000_000],
      ['$1,234,567.5 ADA', 123_456_750],
      ['+5', 500],
      ['+5 ADA', 500],
      ['12 345', 1_234_500],
      ['1 000 000', 100_000_000],
      ["1'000", 100_000],
      ['1’000.5', 100_050],
      ['1\u00a0000', 100_000],
      ['1\u202f000', 100_000],
      ['.5 ADA', 50],
      ['ADA .5', 50],
      ['₳.5', 50],
      ['$0.57 ADA', 57],
      ['5 ETH', 500],
      ['10 each', 1000],
    ] as const)
      expect(units(text, 2), text).toBe(want)
  })

  // #180: a sign or a decimal comma used to be cleaned away (`-5` paid 5, `1,5` paid 15, `1.234,56` paid 1.23456)
  it('refuses a minus sign, in a number or a text cell', () => {
    for (const cell of [-5, -0.5, -Infinity, '-5', '-3', ' -5 ', '−5', '–5', '—5', '‐5', '－5', '⁻5', '₋5', '5-', '-5 ADA', 'ADA -5', '-1,000', '5 - 2', '-.5', '(5)', '( 1,000 )', '(.5) ADA'])
      expect(error(cell, 2), String(cell)).toBe(AMOUNT_NEGATIVE)
    expect(AMOUNT_NEGATIVE).toBe('Amount has a minus sign: only positive amounts can be paid')
  })

  it('refuses a comma that could be a decimal comma', () => {
    for (const text of ['1,5', '1.234,56', '1,50', '1,500', '12,345', '1,000,5', '1,0000', ',5', '5,', '1,000.000,5', '1 000,50', '5,5 ADA', '1,,000', '1.000,000'])
      expect(error(text, 2), text).toBe(AMOUNT_DECIMAL_COMMA)
    expect(AMOUNT_DECIMAL_COMMA).toBe('Amount has a comma that could mean decimals: write 1.5 for decimals, and 1500 or 1,000,000 for thousands')
  })

  it('keeps thousands commas that cannot be misread: two groups or more, or a dot after them', () => {
    expect(units('1,000,000', 0)).toBe(1_000_000)
    expect(units('12,345,678.9', 1)).toBe(123_456_789)
    expect(units('1,500.5', 1)).toBe(15_005)
    expect(units('1,500.', 0)).toBe(1500)
  })

  it('refuses a second dot: `1.000.000` is not 1, `..5` is not 5', () => {
    for (const text of ['1.000.000', '1.234.567', '0.2.9', '..29', '0..29', '..5', '1..2', '1.2.3', '₳1.000.000', '1,000.000.5'])
      expect(error(text, 6), text).toBe(AMOUNT_DOTS)
    expect(AMOUNT_DOTS).toBe('Amount has more than one dot: write 1.5 for decimals, and 1500 or 1,000,000 for thousands')
  })

  it('refuses any other character inside the number instead of joining the digits', () => {
    for (const text of ['1，5', '1٫5', '1．5', '1·5', '1:5', '1/2', '1 5', '5+5', '1½', '½', '５', '1²', '١٥', '1_000', '1 000.5.', '12 34', "1'5", '1, 000', '5 ADA 5', 'approx. 5', '1 000,50 ADA', 'Rs.5', 'No.5', 'ADA.5'])
      expect(units(text, 6), text).toBeUndefined()
    for (const text of ['1，5', '1٫5', '1．5', '1·5', '1:5', '1/2', '1 5', '5+5', '1½', '12 34', "1'5"]) expect(error(text, 6), text).toBe(AMOUNT_INVALID)
  })
})
