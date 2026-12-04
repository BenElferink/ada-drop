import type { TokenAmount, TokenName } from './token'
import type { DrepId, PolicyId, PoolId, StakeKey, TokenId } from './common'

export enum AirdropMethodType {
  EMPTY = '',
  NftHolders = 'NFT Holders',
  TokenHolders = 'Token Holders',
  PoolDelegators = 'Stake Pool Delegators',
  DrepDelegators = 'DRep Delegators',
  CustomList = 'Custom List',
}

/** Which holders a policy-based flow pays: NFT Holders takes any policy (mixed too), Token Holders is the lean one. */
export type HolderKind = 'nft' | 'token'

export interface TokenSelectionSettings {
  tokenId: TokenId
  tokenName: TokenName
  tokenAmount: TokenAmount
  thumb: string
}

export interface PolicyTraitOptions {
  category: string
  trait: string
  amount: number
}

export interface PolicyRankOptions {
  minRange: number
  maxRange: number
  amount: number
}

export interface PolicyWhaleOptions {
  shouldStack: boolean
  groupSize: number
  amount: number
}

export interface PolicySettings {
  policies: {
    policyId: PolicyId
    weight: number

    withTraits?: boolean
    traitOptions?: PolicyTraitOptions[]

    withRanks?: boolean
    rankOptions?: PolicyRankOptions[]

    withWhales?: boolean
    whaleOptions?: PolicyWhaleOptions[]
  }[]
}

export interface DelegatorSettings {
  stakePools: PoolId[]
}

export interface DrepSettings {
  dreps: DrepId[]
}

export interface BlacklistSettings {
  blacklistWallets: StakeKey[]
  blacklistTokens: TokenId[]
}

export interface AirdropSettings extends TokenSelectionSettings, PolicySettings, DelegatorSettings, DrepSettings, BlacklistSettings {
  airdropMethod: AirdropMethodType
}
