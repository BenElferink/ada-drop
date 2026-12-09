import { create } from 'zustand'
import type { PopulatedToken } from '@/@types'
import { deepClone } from '@/functions/deepClone'

export interface IWalletStore {
  tokens: PopulatedToken[]
  /** Every asset unit in the connected wallet (feeds the ADA Handle lookup). */
  assets: { unit: string; quantity: string }[]
  /** The wallet account (`<wallet key>:<stake address>`) `tokens` and `assets` belong to ('' = none). */
  ownerKey: string
  /** True when tokens are being fetched for the account. */
  isFetching: boolean
  setIsFetching: (isFetching: boolean) => void
  /** The account whose tokens were last fetched; each account is fetched once, however many tokens it holds. */
  fetchedFor: string
  /** Returns true the first time it is called for an account (the caller then fetches), false afterwards. */
  claimFetch: (ownerKey: string) => boolean
  /** Drops the previous account's tokens and assets when the connected wallet or its account changes, or on disconnect. */
  resetForWallet: (ownerKey: string) => void
  setAssets: (assets: { unit: string; quantity: string }[]) => void
  setTokens: (tokens: PopulatedToken[]) => void
  addTokens: (tokens: PopulatedToken[]) => void
}

export const useWalletStore = create<IWalletStore>((set, get) => ({
  tokens: [],
  assets: [],
  ownerKey: '',
  isFetching: false,
  setIsFetching: (isFetching) => set({ isFetching }),
  fetchedFor: '',
  claimFetch: (ownerKey) => {
    if (!ownerKey || get().fetchedFor === ownerKey) return false
    set({ fetchedFor: ownerKey })
    return true
  },
  resetForWallet: (ownerKey) => set((state) => (state.ownerKey === ownerKey ? state : { ownerKey, tokens: [], assets: [], fetchedFor: '', isFetching: false })),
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
