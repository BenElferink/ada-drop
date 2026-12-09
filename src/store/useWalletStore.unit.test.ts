import { beforeEach, describe, expect, it } from 'vitest'
import type { PopulatedToken } from '@/@types'
import { useWalletStore } from './useWalletStore'

const token = { tokenId: 'abc' } as PopulatedToken

describe('resetForWallet', () => {
  beforeEach(() => useWalletStore.setState({ tokens: [], assets: [], ownerKey: '', fetchedFor: '' }))

  it('clears the previous wallet tokens and assets when another wallet connects', () => {
    const s = useWalletStore.getState()
    s.resetForWallet('eternl:stake1a')
    s.setTokens([token])
    s.setAssets([{ unit: 'u', quantity: '1' }])

    useWalletStore.getState().resetForWallet('lace:stake1b')

    expect(useWalletStore.getState()).toMatchObject({ ownerKey: 'lace:stake1b', tokens: [], assets: [] })
  })

  it('clears them when another account is picked inside the same wallet', () => {
    const s = useWalletStore.getState()
    s.resetForWallet('eternl:stake1a')
    s.setTokens([token])
    s.setAssets([{ unit: 'u', quantity: '1' }])

    useWalletStore.getState().resetForWallet('eternl:stake1b')

    expect(useWalletStore.getState()).toMatchObject({ ownerKey: 'eternl:stake1b', tokens: [], assets: [] })
  })

  it('clears them on disconnect', () => {
    const s = useWalletStore.getState()
    s.resetForWallet('eternl:stake1a')
    s.setTokens([token])

    useWalletStore.getState().resetForWallet('')

    expect(useWalletStore.getState()).toMatchObject({ ownerKey: '', tokens: [] })
  })

  it('keeps them while the same wallet stays connected', () => {
    const s = useWalletStore.getState()
    s.resetForWallet('eternl:stake1a')
    s.setTokens([token])

    useWalletStore.getState().resetForWallet('eternl:stake1a')

    expect(useWalletStore.getState().tokens).toEqual([token])
  })
})

describe('claimFetch', () => {
  beforeEach(() => useWalletStore.setState({ tokens: [], assets: [], ownerKey: '', fetchedFor: '' }))

  it('lets an account with no tokens fetch exactly once, however often it is asked', () => {
    useWalletStore.getState().resetForWallet('eternl:stake1a')

    const claims = [1, 2, 3, 4].map(() => useWalletStore.getState().claimFetch('eternl:stake1a'))

    expect(claims).toEqual([true, false, false, false])
    expect(useWalletStore.getState().tokens).toEqual([])
  })

  it('fetches again for another account, and again when an account returns after a disconnect', () => {
    const s = () => useWalletStore.getState()
    s().resetForWallet('eternl:stake1a')
    expect(s().claimFetch('eternl:stake1a')).toBe(true)

    s().resetForWallet('eternl:stake1b')
    expect(s().claimFetch('eternl:stake1b')).toBe(true)

    s().resetForWallet('')
    s().resetForWallet('eternl:stake1a')
    expect(s().claimFetch('eternl:stake1a')).toBe(true)
  })

  it('never fetches while nothing is connected', () => {
    expect(useWalletStore.getState().claimFetch('')).toBe(false)
  })
})
