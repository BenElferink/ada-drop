import { beforeEach, describe, expect, it } from 'vitest'
import type { PopulatedToken } from '@/@types'
import { useWalletStore } from './useWalletStore'

const token = { tokenId: 'abc' } as PopulatedToken

describe('resetForWallet', () => {
  beforeEach(() => useWalletStore.setState({ tokens: [], assets: [], ownerKey: '' }))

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
