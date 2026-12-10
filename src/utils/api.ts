import { getQueryStringFromQueryOptions, getWithRetry, requestWithRetry } from '@/functions'
import type { DrepDelegators, DrepInfo, PolicyInfo, PoolInfo, PoolDelegators, PopulatedToken, TokenOwners, Transaction, Wallet, EpochInfo, PolicyHolders } from '@/@types'

class Api {
  baseUrl: string

  constructor() {
    this.baseUrl = '/api'
  }

  epoch = {
    getData: (): Promise<EpochInfo> => {
      const uri = `${this.baseUrl}/epoch`

      return getWithRetry<EpochInfo>(uri)
    },
  }

  wallet = {
    getData: (
      walletId: string,
      queryOptions?: {
        withStakePool?: boolean
        withTokens?: boolean
        populateTokens?: boolean
      }
    ): Promise<Wallet> => {
      const uri = `${this.baseUrl}/wallet/${encodeURIComponent(walletId)}` + getQueryStringFromQueryOptions(queryOptions)

      return getWithRetry<Wallet>(uri)
    },
    /** `getData` for callers that decide on the failure: rejects with an `ApiRequestError` and its status. */
    request: (walletId: string): Promise<Wallet> => requestWithRetry<Wallet>(`${this.baseUrl}/wallet/${encodeURIComponent(walletId)}`),
  }

  policy = {
    getData: (
      policyId: string,
      queryOptions?: {
        allTokens?: boolean
        withBurned?: boolean
        withRanks?: boolean
      }
    ): Promise<PolicyInfo> => {
      const uri = `${this.baseUrl}/policy/${encodeURIComponent(policyId)}` + getQueryStringFromQueryOptions(queryOptions)

      return getWithRetry<PolicyInfo>(uri)
    },
    /** Every holder of a policy per stake key, from one scan; rejects with an `ApiRequestError`, status 501 when the server can't scan (no Kupo key). */
    getHolders: (
      policyId: string,
      queryOptions: {
        /** The previous page's `next`; omit for the first page. */
        after?: string
        excludeTokens?: string[]
      }
    ): Promise<PolicyHolders> => {
      const { after, excludeTokens } = queryOptions
      const uri =
        `${this.baseUrl}/policy/${encodeURIComponent(policyId)}/holders` +
        getQueryStringFromQueryOptions({ after, excludeTokens: excludeTokens?.length ? excludeTokens.join(',') : undefined })

      return requestWithRetry<PolicyHolders>(uri)
    },
  }

  token = {
    getData: (
      tokenId: string,
      queryOptions?: {
        populateMintTx?: boolean
      }
    ): Promise<PopulatedToken> => {
      const uri = `${this.baseUrl}/token/${encodeURIComponent(tokenId)}` + getQueryStringFromQueryOptions(queryOptions)

      return getWithRetry<PopulatedToken>(uri)
    },
    getOwners: (
      tokenId: string,
      queryOptions?: {
        page?: number
      }
    ): Promise<TokenOwners> => {
      const uri = `${this.baseUrl}/token/${encodeURIComponent(tokenId)}/owners` + getQueryStringFromQueryOptions(queryOptions)

      return getWithRetry<TokenOwners>(uri)
    },
  }

  stakePool = {
    getData: (poolId: string): Promise<PoolInfo> => {
      const uri = `${this.baseUrl}/pool/${encodeURIComponent(poolId)}`

      return getWithRetry<PoolInfo>(uri)
    },
    getDelegators: (
      poolId: string,
      queryOptions?: {
        page?: number
      }
    ): Promise<PoolDelegators> => {
      const uri = `${this.baseUrl}/pool/${encodeURIComponent(poolId)}/delegators` + getQueryStringFromQueryOptions(queryOptions)

      return getWithRetry<PoolDelegators>(uri)
    },
  }

  drep = {
    getData: (drepId: string): Promise<DrepInfo> => {
      const uri = `${this.baseUrl}/drep/${encodeURIComponent(drepId)}`

      return getWithRetry<DrepInfo>(uri)
    },
    getDelegators: (
      drepId: string,
      queryOptions?: {
        page?: number
      }
    ): Promise<DrepDelegators> => {
      const uri = `${this.baseUrl}/drep/${encodeURIComponent(drepId)}/delegators` + getQueryStringFromQueryOptions(queryOptions)

      return getWithRetry<DrepDelegators>(uri)
    },
  }

  transaction = {
    getData: (
      transactionId: string,
      queryOptions?: {
        withUtxos?: boolean
      }
    ): Promise<Transaction> => {
      const uri = `${this.baseUrl}/transaction/${encodeURIComponent(transactionId)}` + getQueryStringFromQueryOptions(queryOptions)

      return getWithRetry<Transaction>(uri)
    },
  }
}

const api = new Api()

export default api
