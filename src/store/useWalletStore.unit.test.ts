import { beforeEach, describe, expect, it } from 'vitest'
import type { PopulatedToken } from '@/@types'
import { useWalletStore } from './useWalletStore'

const token = { tokenId: 'abc' } as PopulatedToken

describe('resetForWallet', () => {
  beforeEach(() => useWalletStore.setState({ tokens: [], assets: [], walletKey: '' }))

  it('clears the previous wallet tokens and assets when another wallet connects', () => {
    const s = useWalletStore.getState()
    s.resetForWallet('eternl')
    s.setTokens([token])
    s.setAssets([{ unit: 'u', quantity: '1' }])

    useWalletStore.getState().resetForWallet('lace')

    expect(useWalletStore.getState()).toMatchObject({ walletKey: 'lace', tokens: [], assets: [] })
  })

  it('clears them on disconnect', () => {
    const s = useWalletStore.getState()
    s.resetForWallet('eternl')
    s.setTokens([token])

    useWalletStore.getState().resetForWallet('')

    expect(useWalletStore.getState()).toMatchObject({ walletKey: '', tokens: [] })
  })

  it('keeps them while the same wallet stays connected', () => {
    const s = useWalletStore.getState()
    s.resetForWallet('eternl')
    s.setTokens([token])

    useWalletStore.getState().resetForWallet('eternl')

    expect(useWalletStore.getState().tokens).toEqual([token])
  })
})
