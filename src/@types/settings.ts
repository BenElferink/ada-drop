import type { TokenAmount, TokenName } from './token'
import type { DrepId, PolicyId, PoolId, StakeKey, TokenId } from './common'

export enum AirdropMethodType {
  EMPTY = '',
  Holders = 'Token & NFT Holders',
  PoolDelegators = 'Stake Pool Delegators',
  DrepDelegators = 'DRep Delegators',
  CustomList = 'Custom List',
}

/**
 * What a policy holds, as far as the policies step can tell from the chain: only NFTs, only fungible tokens, both,
 * or not known (not looked up yet, the lookup failed, or nothing is minted). It only decides what the step shows.
 */
export type PolicyKind = 'nft' | 'token' | 'mixed' | 'unknown'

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
  /** The connected known wallet's own setup was chosen on the Airdrop Method step: its LP farmers are paid too (#187). */
  knownSetup?: boolean
}
