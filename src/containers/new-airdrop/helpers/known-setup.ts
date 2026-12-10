import knownWallets from '@/data/known-wallets.json'
import { INIT_AIRDROP_SETTINGS, INIT_POLICY_SETTINGS } from '@/constants'
import { deepClone } from '@/functions/deepClone'
import { AirdropMethodType, type AirdropSettings, type KnownWallet, type PolicyId, type StakeKey } from '@/@types'

/** A known wallet that has a setup of its own: a policy whose CSWAP LP farmers it pays as holders. */
export type KnownSetup = KnownWallet & { lpTokens: { forPolicyId: PolicyId; cswap: string } }

/**
 * The connected wallet's own setup, offered on the Airdrop Method step (#187); none for any other wallet.
 * Only entries of `known-wallets.json` with LP tokens have a setup to apply.
 */
export const knownSetupFor = (stakeKey: StakeKey | null | undefined): KnownSetup | undefined => {
  if (!stakeKey) return undefined
  const known = (knownWallets as KnownWallet[]).find((w) => w.wallets.includes(stakeKey))
  return known?.lpTokens?.forPolicyId && known.lpTokens.cswap ? (known as KnownSetup) : undefined
}

/** Choosing the setup: Holders with the known policy pre-added, every field still editable. */
export const knownSetupSettings = (known: KnownSetup): AirdropSettings => ({
  ...deepClone<AirdropSettings>(INIT_AIRDROP_SETTINGS),
  airdropMethod: AirdropMethodType.Holders,
  knownSetup: true,
  policies: [{ ...deepClone(INIT_POLICY_SETTINGS), policyId: known.lpTokens.forPolicyId }],
})

/**
 * The snapshot adds the known policy's LP farmers only when the creator chose its setup, is that known wallet, and
 * still has the policy listed; never just because the creator's wallet is known (#187).
 */
export const includesLpFarmers = (stakeKey: StakeKey, settings: AirdropSettings): KnownSetup | undefined => {
  if (!settings.knownSetup) return undefined
  const known = knownSetupFor(stakeKey)
  return known && settings.policies.some((p) => p.policyId === known.lpTokens.forPolicyId) ? known : undefined
}
