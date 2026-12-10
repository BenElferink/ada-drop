import { INIT_POLICY_SETTINGS } from '@/constants'
import { deepClone } from '@/functions/deepClone'
import type { BaseToken, PolicyKind, PolicyRankOptions, PolicySettings, PolicyTraitOptions, PolicyWhaleOptions } from '@/@types'

type Policy = PolicySettings['policies'][number]

/** A Cardano policy ID: 28 bytes as hex. Only these are looked up while typing. */
export const isPolicyIdShaped = (policyId: string) => /^[0-9a-f]{56}$/i.test(policyId)

/**
 * The kind of a policy from the tokens `api.policy.getData` returns (its first page; burned tokens left out).
 * `isFungible` means "supply above 1", so an edition NFT reads as a token and a supply-1 token as an NFT:
 * the kind is a hint for what to show first, never a reason to drop an option.
 */
export const kindOfTokens = (tokens: Pick<BaseToken, 'isFungible'>[]): PolicyKind => {
  if (!tokens.length) return 'unknown'

  const fungibles = tokens.filter(({ isFungible }) => isFungible).length

  return fungibles === 0 ? 'nft' : fungibles === tokens.length ? 'token' : 'mixed'
}

/** Whether trait, rank or whale points are switched on for a policy (complete rows or not). */
export const hasPointsOn = ({ withTraits, withRanks, withWhales }: Policy) => !!withTraits || !!withRanks || !!withWhales

/**
 * Where the trait, rank and whale points sit: open for NFT and mixed policies, under a collapsed section for
 * tokens and policies not known yet. Never hidden, so a wrong guess leaves every option reachable.
 */
export const pointsPlacement = (kind: PolicyKind): 'open' | 'collapsed' => (kind === 'nft' || kind === 'mixed' ? 'open' : 'collapsed')

/**
 * Whether the policies step shows a policy's Weight. A lone policy's weight cancels out of its share
 * (held × amount / (total held × weight) × weight), so a lone token policy without points hides it.
 * Weight 0 means "points only", so it stays visible whenever points are on, and for NFT, mixed and unknown policies.
 */
export const showsWeight = (kind: PolicyKind, policyCount: number, policy: Policy) => kind !== 'token' || policyCount >= 2 || hasPointsOn(policy)

/** Per row, whether the policies step shows Weight. The step renders from this, and `toPolicySettings` sends from it. */
export const weightVisibility = (policies: Policy[], kindOf: (policyId: string) => PolicyKind): boolean[] => {
  const count = policies.filter(({ policyId }) => !!policyId).length
  return policies.map((obj) => showsWeight(kindOf(obj.policyId), count, obj))
}

/**
 * A points, weight or range field's rule: a finite number of 0 or more, or `null` to leave the value as it was.
 * Only plain decimals: `Infinity`, `1e999` and `0x10` are numbers to `Number`, so they are refused here, not at the plan step (#180).
 */
export const readNumberField = (v: string): number | null => {
  // plain decimals only: `Number` also reads `0x10`, `1e3` and `Infinity`
  if (!/^\s*(?:\d+\.?\d*|\.\d+)?\s*$/.test(v)) return null
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** A finite number above 0. */
const isPositive = (n: number) => Number.isFinite(n) && n > 0

/** A points row the snapshot uses: every field filled, every number finite and above 0 (so a rank range starting at 0 is left out). */
export const isTraitRowComplete = ({ category, trait, amount }: PolicyTraitOptions) => !!category && !!trait && isPositive(amount)
export const isRankRowComplete = ({ minRange, maxRange, amount }: PolicyRankOptions) => isPositive(minRange) && isPositive(maxRange) && isPositive(amount)
export const isWhaleRowComplete = ({ groupSize, amount }: PolicyWhaleOptions) => isPositive(groupSize) && isPositive(amount)

/** A points list switched on starts with one empty row; switched off, it has none. */
export const pointsRowsOnToggle = <Row>(on: boolean, init: Row): Row[] => (on ? [deepClone(init)] : [])

/** A points list without one row: the last row is emptied, not removed. */
export const withoutPointsRow = <Row>(rows: Row[], idx: number, init: Row): Row[] => {
  const arr = deepClone(rows)
  if (arr.length > 1) {
    arr.splice(idx, 1)
    return arr
  }
  return [deepClone(init)]
}

/**
 * What the policies step hands to the snapshot: the old Holder Snapshot rules, unchanged. Rows without a policy ID
 * are dropped, incomplete point rows are dropped and the `with*` flags follow what's left, whatever the policy's kind.
 * One addition: a weight the step doesn't show (a lone token policy without points) is 1, so a 0 left from a removed
 * second policy can't zero every payout, and the share is the exact one.
 */
export const toPolicySettings = (policies: Policy[], kindOf: (policyId: string) => PolicyKind): Policy[] => {
  const nonEmpties = policies.filter(({ policyId }) => !!policyId)
  const shown = weightVisibility(nonEmpties, kindOf)

  return nonEmpties.map((obj, idx) => {
    let traitOptions: PolicyTraitOptions[] = []
    if (obj.withTraits && obj.traitOptions) {
      traitOptions = obj.traitOptions.filter(isTraitRowComplete)
    }

    let rankOptions: PolicyRankOptions[] = []
    if (obj.withRanks && obj.rankOptions) {
      rankOptions = obj.rankOptions.filter(isRankRowComplete)
    }

    let whaleOptions: PolicyWhaleOptions[] = []
    if (obj.withWhales && obj.whaleOptions) {
      whaleOptions = obj.whaleOptions.filter(isWhaleRowComplete)
    }

    return {
      ...obj,
      weight: shown[idx] ? obj.weight : INIT_POLICY_SETTINGS.weight,
      withTraits: !!traitOptions.length,
      traitOptions,
      withRanks: !!rankOptions.length,
      rankOptions,
      withWhales: !!whaleOptions.length,
      whaleOptions,
    }
  })
}
