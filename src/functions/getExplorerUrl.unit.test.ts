import { describe, expect, it } from 'vitest'
import { getExplorerUrl } from './getExplorerUrl'

describe('getExplorerUrl', () => {
  it('builds the cardanoscan page of each link type', () => {
    expect(getExplorerUrl('tx', 'abc')).toBe('https://cardanoscan.io/transaction/abc')
    expect(getExplorerUrl('stakeKey', 'stake1abc')).toBe('https://cardanoscan.io/stakeKey/stake1abc')
    expect(getExplorerUrl('address', 'addr1abc')).toBe('https://cardanoscan.io/address/addr1abc')
    expect(getExplorerUrl('pool', 'pool1abc')).toBe('https://cardanoscan.io/pool/pool1abc')
    expect(getExplorerUrl('token', 'abc')).toBe('https://cardanoscan.io/token/abc')
    expect(getExplorerUrl('policy', 'abc')).toBe('https://cardanoscan.io/tokenPolicy/abc')
    expect(getExplorerUrl('drep', 'drep1abc')).toBe('https://cardanoscan.io/drep/drep1abc')
  })
})
