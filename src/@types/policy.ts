import type { PolicyId } from './common'
import type { BaseToken, RankedToken } from './token'

export interface PolicyInfo {
  policyId: PolicyId
  tokens: BaseToken[] | RankedToken[]
}

/** One stake key's holdings of a policy, as the snapshot counts them. */
export interface PolicyHolder {
  stakeKey: string
  /** Where the snapshot pays this stake key: its address with the earliest unspent output holding the policy. */
  address: string
  /** NFTs (tokens with a supply of 1) held. */
  nfts: number
  /** Whole fungible tokens held (each address's amount floored to the token's decimals). */
  fungibleAmount: number
}

/** Address-token holdings left out of a policy snapshot, by reason. */
export interface PolicyHoldersExcluded {
  scriptAddresses: number
  noStakeKey: number
  notShelley: number
  excludedTokens: number
}

export interface PolicyHolders {
  policyId: PolicyId
  /** Tokens of the policy held right now, minus excluded ones. */
  tokenCount: number
  fungibleTokenCount: number
  /** Stake keys across all pages. */
  holderCount: number
  excluded: PolicyHoldersExcluded
  /** This page's holders, in stake-key order. */
  holders: PolicyHolder[]
  /** Pass as `after` for the next page; null on the last page. */
  next: string | null
}
