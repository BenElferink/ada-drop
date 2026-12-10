import { useCallback, useEffect, useRef } from 'react'
import api from '@/utils/api'
import { useWalletStore } from '@/store'
import type { PopulatedToken } from '@/@types'
import { deepClone } from '@/functions/deepClone'
import { ADA, CHAIN_API_CONCURRENCY, POPULATED_LOVELACE } from '@/constants'
import { useWallet } from '@ada-anvil/weld/react'
import { useCip30Api, useOwnerKey, useStakeKey } from '@/containers/connect-wallet/weld'
import { cip30BalanceToAssets } from '@/functions/payout/cip30Utxos'
import { chunk, eachLimit, formatTokenAmountFromChain } from '@/functions'

interface UseConnectedWallet {
  stakeKey: string
  lovelaces: number
  tokens: PopulatedToken[]
  refetch: () => Promise<void>
  isFetching: boolean
}

type WalletAsset = { unit: string; quantity: string }

const fetchTokens = async (assets?: WalletAsset[]): Promise<PopulatedToken[]> => {
  try {
    const tokens: PopulatedToken[] = []

    await eachLimit<WalletAsset[]>(chunk<WalletAsset>(assets || [], 10), CHAIN_API_CONCURRENCY, async (items) => {
      for await (const { unit, quantity } of items) {
        try {
          const fetchedToken = await api.token.getData(unit)

          if (fetchedToken.isFungible) {
            fetchedToken.tokenAmount.onChain = Number(quantity)
            fetchedToken.tokenAmount.display = formatTokenAmountFromChain(quantity, fetchedToken.tokenAmount.decimals)

            tokens.push(fetchedToken)
          }
        } catch (error: any) {
          if (error.code === 'ECONNRESET') {
            console.warn('Connection reset error...')
          } else {
            console.error(error.message)
          }
        }
      }
    })

    return tokens
  } catch (error) {
    console.error(error)
    return []
  }
}

/**
 * Shared by every mounted instance of the hook (the connect button and several steps): only the
 * latest token read applies, and a balance change starts one read, not one per instance (#158).
 */
let fetchSeq = 0
let seenBalance = { ownerKey: '', balance: '' }

export const useConnectedWallet = (): UseConnectedWallet => {
  const lovelaces = useWallet((s) => (s.isConnected ? s.balanceLovelace : 0)) || 0
  const stakeKey = useStakeKey()
  // switching accounts inside one wallet keeps the wallet key, so the stake address is part of the identity
  const ownerKey = useOwnerKey()
  const connected = !!ownerKey
  // the CIP-30 API of the account `ownerKey` names (both change together on connect)
  const cip30Api = useCip30Api()
  const apiRef = useRef(cip30Api)
  apiRef.current = cip30Api
  const { tokens, addTokens, setTokens, setAssets, resetForWallet, claimFetch, isFetching, setIsFetching } = useWalletStore()
  /** The wallet's whole balance (CBOR), refreshed by Weld every 30 s: a change means a top-up or a spend. */
  const balanceEncoded = useWallet((s) => (s.isConnected ? s.balanceEncoded : '')) || ''

  const refetch = useCallback(
    async () => {
      const walletApi = apiRef.current
      if (!ownerKey || !walletApi) return
      const seq = ++fetchSeq
      // a newer read (or another account) took over: this one's results no longer apply
      const current = () => seq === fetchSeq && useWalletStore.getState().ownerKey === ownerKey
      setIsFetching(true)
      try {
        const assets = cip30BalanceToAssets(await walletApi.getBalance())
        if (!current()) return
        setAssets(assets)
        const fetched = await fetchTokens(assets)
        if (!current()) return
        // tokens the wallet no longer holds are dropped (by the wallet's own balance, so a failed
        // metadata lookup never drops a held token); ADA comes from Weld's balance
        const held = new Set(assets.map((a) => a.unit))
        setTokens(useWalletStore.getState().tokens.filter((t) => t.tokenId === 'lovelace' || held.has(t.tokenId)))
        addTokens(fetched)
      } catch (error) {
        console.error(error)
      } finally {
        if (current()) setIsFetching(false)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ownerKey]
  )

  // another wallet or account (or none) is connected: the previous wallet's tokens and assets no longer apply
  useEffect(() => {
    resetForWallet(ownerKey)
  }, [ownerKey, resetForWallet])

  // once per account, also when it holds no tokens
  useEffect(() => {
    if (claimFetch(ownerKey)) refetch()
  }, [ownerKey, claimFetch, refetch])

  // the balance changed after the first read (a top-up, or a payout): token balances are read again (#158)
  useEffect(() => {
    if (!ownerKey || !balanceEncoded) return
    const seen = seenBalance
    if (seen.ownerKey === ownerKey && seen.balance === balanceEncoded) return
    seenBalance = { ownerKey, balance: balanceEncoded }
    // the first balance of an account is read by the fetch above
    if (seen.ownerKey !== ownerKey || !seen.balance) return
    refetch()
  }, [ownerKey, balanceEncoded, refetch])

  useEffect(() => {
    if (connected && !!lovelaces)
      addTokens([
        {
          ...deepClone(POPULATED_LOVELACE),
          tokenAmount: {
            onChain: Number(lovelaces),
            display: formatTokenAmountFromChain(lovelaces || 0, ADA['DECIMALS']),
            decimals: ADA['DECIMALS'],
          },
        },
      ])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, lovelaces])

  return {
    stakeKey: stakeKey || '',
    lovelaces: Number(lovelaces || '0'),
    tokens,
    refetch,
    isFetching,
  }
}
