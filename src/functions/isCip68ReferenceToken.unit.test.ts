import { describe, expect, it } from 'vitest'
import { isCip68ReferenceToken } from './isCip68ReferenceToken'

const POLICY = '8fe8039d057c71fdfb1095e260f153f18a5834d85d9c868ddf7307bc'

describe('isCip68ReferenceToken', () => {
  it.each([
    ['label 100 reference (ANGELS)', `${POLICY}000643b0414e47454c53`, true],
    ['upper-case hex', `${POLICY}000643B0414E47454C53`, true],
    ['label 333 fungible token', `${POLICY}0014df10414e47454c53`, false],
    ['label 222 NFT', `${POLICY}000de140414e47454c53`, false],
    ['CIP-25 name', `${POLICY}414e47454c53`, false],
    ['empty asset name', POLICY, false],
  ])('%s', (_label, tokenId, expected) => {
    expect(isCip68ReferenceToken(tokenId)).toBe(expected)
  })
})
