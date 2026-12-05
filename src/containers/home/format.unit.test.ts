import { describe, expect, it } from 'vitest'
import { dateLabel, formatQuantity, monthLabel, shortKey, totalCount } from './format'

describe('formatQuantity', () => {
  it('applies decimals and groups thousands', () => {
    expect(formatQuantity('33326000000', 6)).toBe('33,326')
    expect(formatQuantity('1229500000', 6)).toBe('1,229.5')
    expect(formatQuantity('600', 0)).toBe('600')
  })

  it('stays exact above 2^53', () => {
    expect(formatQuantity('123456789012345678901234567890', 0)).toBe('123,456,789,012,345,678,901,234,567,890')
  })

  it('truncates long fractions but never shows a non-zero amount as 0', () => {
    expect(formatQuantity('1999999', 6)).toBe('1.99')
    expect(formatQuantity('5', 6)).toBe('0.000005')
    expect(formatQuantity('0', 6)).toBe('0')
  })
})

describe('labels', () => {
  it('formats months, dates and keys', () => {
    expect(monthLabel('2026-12')).toBe('Dec 2026')
    expect(dateLabel('2026-12-01T23:59:59.999Z')).toBe('2026-12-01')
    expect(shortKey('stake1uxalice0000000000000000000000000000000000000000000')).toBe('stake1uxalic…0000000')
  })

  it('sums month counts', () => {
    expect(
      totalCount([
        { month: '2026-12', count: 1 },
        { month: '2026-11', count: 4 },
      ])
    ).toBe(5)
  })
})
