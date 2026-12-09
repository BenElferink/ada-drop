import { create } from 'zustand'
import type { PopulatedToken } from '@/@types'
import { deepClone } from '@/functions/deepClone'

export interface IWalletStore {
  tokens: PopulatedToken[]
  /** Every asset unit in the connected wallet (feeds the ADA Handle lookup). */
  assets: { unit: string; quantity: string }[]
  /** The wallet `tokens` and `assets` belong to ('' = none). */
  walletKey: string
  /** Drops the previous wallet's tokens and assets when the connected wallet changes or disconnects. */
  resetForWallet: (walletKey: string) => void
  setAssets: (assets: { unit: string; quantity: string }[]) => void
  setTokens: (tokens: PopulatedToken[]) => void
  addTokens: (tokens: PopulatedToken[]) => void
}

export const useWalletStore = create<IWalletStore>((set) => ({
  tokens: [],
  assets: [],
  walletKey: '',
  resetForWallet: (walletKey) => set((state) => (state.walletKey === walletKey ? state : { walletKey, tokens: [], assets: [] })),
  setAssets: (assets) => set({ assets }),
  setTokens: (tokens) => set({ tokens }),
  addTokens: (tokens) =>
    set((state) => {
      const prev = deepClone(state.tokens)

      tokens.forEach((newItem) => {
        const foundIdx = prev.findIndex((oldItem) => oldItem.tokenId === newItem.tokenId)

        if (foundIdx !== -1) {
          prev[foundIdx] = { ...prev[foundIdx], ...newItem }
        } else if (newItem.tokenId === 'lovelace') {
          prev.unshift(newItem)
        } else {
          prev.push(newItem)
        }
      })

      return { tokens: prev }
    }),
}))
