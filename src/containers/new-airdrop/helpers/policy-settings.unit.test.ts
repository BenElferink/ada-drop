// #180: a points, weight or range field only takes finite numbers, and a points row pays only a finite positive amount.
import { describe, expect, it } from 'vitest'
import { isRankRowComplete, isTraitRowComplete, isWhaleRowComplete, readNumberField } from './policy-settings'

describe('readNumberField', () => {
  it('reads finite numbers of 0 or more', () => {
    for (const [text, want] of [
      ['5', 5],
      ['0', 0],
      ['', 0],
      ['2.5', 2.5],
      ['.5', 0.5],
      ['5.', 5],
    ] as const)
      expect(readNumberField(text), text).toBe(want)
  })

  it('leaves the value as it was for anything but a plain decimal', () => {
    for (const text of ['-1', 'Infinity', '-Infinity', '1e999', '1e3', '0x10', '0b1', '+5', '1,5', 'abc', 'NaN']) expect(readNumberField(text), text).toBeNull()
  })
})

describe('points rows', () => {
  it('pay only a finite positive amount', () => {
    for (const amount of [Infinity, -Infinity, NaN, -5, 0]) {
      expect(isTraitRowComplete({ category: 'Eyes', trait: 'Laser', amount }), String(amount)).toBe(false)
      expect(isRankRowComplete({ minRange: 1, maxRange: 10, amount }), String(amount)).toBe(false)
      expect(isWhaleRowComplete({ groupSize: 5, amount, shouldStack: false }), String(amount)).toBe(false)
    }
    expect(isTraitRowComplete({ category: 'Eyes', trait: 'Laser', amount: 5 })).toBe(true)
    expect(isRankRowComplete({ minRange: 1, maxRange: 10, amount: 0.5 })).toBe(true)
    expect(isWhaleRowComplete({ groupSize: 5, amount: 2, shouldStack: true })).toBe(true)
  })

  it('need finite ranges and group sizes', () => {
    expect(isRankRowComplete({ minRange: 1, maxRange: Infinity, amount: 5 })).toBe(false)
    expect(isWhaleRowComplete({ groupSize: Infinity, amount: 5, shouldStack: false })).toBe(false)
  })
})
