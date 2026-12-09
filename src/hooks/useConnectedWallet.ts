import { useCallback, useEffect } from 'react'
import api from '@/utils/api'
import { useWalletStore } from '@/store'
import type { PopulatedToken } from '@/@types'
import type { AssetExtended } from '@meshsdk/core'
import { deepClone } from '@/functions/deepClone'
import { ADA, CHAIN_API_CONCURRENCY, POPULATED_LOVELACE } from '@/constants'
import { useWallet } from '@ada-anvil/weld/react'
import { dropMeshWallet, getMeshWallet, useOwnerKey, useStakeKey } from '@/containers/connect-wallet/weld'
import { chunk, eachLimit, formatTokenAmountFromChain } from '@/functions'

interface UseConnectedWallet {
  stakeKey: string
  lovelaces: number
  tokens: PopulatedToken[]
  refetch: () => Promise<void>
  isFetching: boolean
}

const fetchTokens = async (assets?: AssetExtended[]): Promise<PopulatedToken[]> => {
  try {
    const tokens: PopulatedToken[] = []

    await eachLimit<AssetExtended[]>(chunk<AssetExtended>(assets || [], 10), CHAIN_API_CONCURRENCY, async (items) => {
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

export const useConnectedWallet = (): UseConnectedWallet => {
  const lovelaces = useWallet((s) => (s.isConnected ? s.balanceLovelace : 0)) || 0
  const stakeKey = useStakeKey()
  // switching accounts inside one wallet keeps the wallet key, so the stake address is part of the identity
  const ownerKey = useOwnerKey()
  const connected = !!ownerKey
  const { tokens, addTokens, setAssets, resetForWallet, claimFetch, isFetching, setIsFetching } = useWalletStore()

  const refetch = useCallback(
    async () => {
      if (!ownerKey) return
      setIsFetching(true)
      try {
        const assets = await (await getMeshWallet(ownerKey)).getAssets()
        if (useWalletStore.getState().ownerKey !== ownerKey) return
        setAssets(assets)
        const fetched = await fetchTokens(assets)
        if (useWalletStore.getState().ownerKey === ownerKey) addTokens(fetched)
      } catch (error) {
        console.error(error)
      } finally {
        if (useWalletStore.getState().ownerKey === ownerKey) setIsFetching(false)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ownerKey]
  )

  // another wallet or account (or none) is connected: the previous wallet's tokens and assets no longer apply
  useEffect(() => {
    resetForWallet(ownerKey)
    if (!ownerKey) dropMeshWallet()
  }, [ownerKey, resetForWallet])

  // once per account, also when it holds no tokens
  useEffect(() => {
    if (claimFetch(ownerKey)) refetch()
  }, [ownerKey, claimFetch, refetch])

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
