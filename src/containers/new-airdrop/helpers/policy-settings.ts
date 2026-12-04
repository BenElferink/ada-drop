import { INIT_POLICY_SETTINGS } from '@/constants'
import type { HolderKind, PolicyRankOptions, PolicySettings, PolicyTraitOptions, PolicyWhaleOptions } from '@/@types'

type Policy = PolicySettings['policies'][number]

/**
 * Whether the policies step shows Weight. A lone policy's weight cancels out of its share
 * (held × amount / (total held × weight) × weight), so Token Holders shows it only with 2+ policies.
 * NFT points don't scale with weight, and weight 0 means points only, so NFT Holders always shows it.
 */
export const showsWeight = (kind: HolderKind, policyCount: number) => kind === 'nft' || policyCount >= 2

/**
 * What the policies step hands to the snapshot: rows without a policy ID dropped, and incomplete point rows dropped
 * (the `with*` flags follow what's left). NFT Holders is the old Holder Snapshot as it was. Token Holders has no
 * points, and a hidden weight is the default, so a 0 left from a removed second policy can't zero every payout.
 */
export const toPolicySettings = (policies: Policy[], kind: HolderKind): Policy[] => {
  const nonEmpties = policies.filter(({ policyId }) => !!policyId)
  const withPoints = kind === 'nft'
  const showWeight = showsWeight(kind, nonEmpties.length)

  return nonEmpties.map((obj) => {
    let traitOptions: PolicyTraitOptions[] = []
    if (withPoints && obj.withTraits && obj.traitOptions) {
      traitOptions = obj.traitOptions.filter((obj) => !!obj.category && !!obj.trait && !!obj.amount)
    }

    let rankOptions: PolicyRankOptions[] = []
    if (withPoints && obj.withRanks && obj.rankOptions) {
      rankOptions = obj.rankOptions.filter((obj) => !!obj.minRange && !!obj.maxRange && !!obj.amount)
    }

    let whaleOptions: PolicyWhaleOptions[] = []
    if (withPoints && obj.withWhales && obj.whaleOptions) {
      whaleOptions = obj.whaleOptions.filter((obj) => !!obj.groupSize && !!obj.amount)
    }

    return {
      ...obj,
      weight: showWeight ? obj.weight : INIT_POLICY_SETTINGS.weight,
      withTraits: !!traitOptions.length,
      traitOptions,
      withRanks: !!rankOptions.length,
      rankOptions,
      withWhales: !!whaleOptions.length,
      whaleOptions,
    }
  })
}
