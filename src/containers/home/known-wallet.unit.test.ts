import { describe, expect, it } from 'vitest'
import { findKnownWallet } from './known-wallet'

describe('findKnownWallet', () => {
  it('finds a listed stake key', () => {
    expect(findKnownWallet('stake1uyu5665h73ly62ashkm88u3sexkjqg736ktndzvn7ufy2usyw6crz')).toMatchObject({ name: 'Angel Finance', icon: '/assets/angels.svg' })
  })

  it('returns nothing for any other key', () => {
    expect(findKnownWallet('stake1unknown')).toBeUndefined()
    expect(findKnownWallet('')).toBeUndefined()
  })
})
