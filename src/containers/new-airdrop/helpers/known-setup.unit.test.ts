// #187: a known wallet's setup is offered on the Airdrop Method step, and applies only when it was chosen.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AirdropSettings, PolicyHolders } from '@/@types'

const api = vi.hoisted(() => ({
  policy: { getData: vi.fn(), getHolders: vi.fn() },
  token: { getData: vi.fn(), getOwners: vi.fn() },
  wallet: { getData: vi.fn() },
  stakePool: { getDelegators: vi.fn() },
  drep: { getDelegators: vi.fn() },
}))
const cswap = vi.hoisted(() => ({ getFarmers: vi.fn() }))
vi.mock('@/utils/api', () => ({ default: api }))
vi.mock('@/utils/cswap', () => ({ default: cswap }))

import { includesLpFarmers, knownSetupFor, knownSetupSettings } from './known-setup'
import { runSnapshot } from './run-snapshot'
import { INIT_AIRDROP_SETTINGS, INIT_POLICY_SETTINGS } from '@/constants'
import { AirdropMethodType } from '@/@types'
import knownWallets from '@/data/known-wallets.json'

const ANGEL = knownWallets[0]
const ANGEL_KEY = ANGEL.wallets[0]
const ANGEL_POLICY = ANGEL.lpTokens!.forPolicyId
const OTHER_KEY = `stake1u${'0'.repeat(52)}`
const FARMER_KEY = `stake1u${'7'.repeat(52)}`
const FARMER_ADDR = `addr1q${'7'.repeat(92)}`

describe('knownSetupFor', () => {
  it('offers the setup to a known wallet with one', () => {
    expect(knownSetupFor(ANGEL_KEY)).toMatchObject({ name: 'Angel Finance', icon: '/assets/angels.svg', description: ANGEL.description })
  })

  it('offers nothing to any other wallet', () => {
    for (const key of [OTHER_KEY, '', undefined, null]) expect(knownSetupFor(key), String(key)).toBeUndefined()
  })
})

describe('knownSetupSettings', () => {
  it('pre-fills Holders with the known policy and marks the setup chosen', () => {
    const s = knownSetupSettings(knownSetupFor(ANGEL_KEY)!)
    expect(s).toEqual({
      ...structuredClone(INIT_AIRDROP_SETTINGS),
      airdropMethod: AirdropMethodType.Holders,
      knownSetup: true,
      policies: [{ ...structuredClone(INIT_POLICY_SETTINGS), policyId: ANGEL_POLICY }],
    })
  })

  it('gives a fresh copy each time, so editing one form never changes the next', () => {
    const a = knownSetupSettings(knownSetupFor(ANGEL_KEY)!)
    a.policies[0].traitOptions!.push({ category: 'x', trait: 'y', amount: 1 })
    expect(knownSetupSettings(knownSetupFor(ANGEL_KEY)!).policies[0].traitOptions).toHaveLength(1)
    expect(INIT_AIRDROP_SETTINGS.policies).toEqual([])
  })
})

describe('includesLpFarmers', () => {
  const holders = (over: Partial<AirdropSettings> = {}): AirdropSettings => ({
    ...structuredClone(INIT_AIRDROP_SETTINGS),
    airdropMethod: AirdropMethodType.Holders,
    policies: [{ ...structuredClone(INIT_POLICY_SETTINGS), policyId: ANGEL_POLICY }],
    ...over,
  })

  it('only with the known setup chosen, the known wallet, and its policy still listed', () => {
    expect(!!includesLpFarmers(ANGEL_KEY, holders({ knownSetup: true }))).toBe(true)
    // a regular Holders form with the same policy: no farmers (they used to be added silently)
    expect(!!includesLpFarmers(ANGEL_KEY, holders())).toBe(false)
    expect(!!includesLpFarmers(ANGEL_KEY, holders({ knownSetup: false }))).toBe(false)
    // the policy removed afterwards
    expect(!!includesLpFarmers(ANGEL_KEY, holders({ knownSetup: true, policies: [] }))).toBe(false)
    // another wallet, even with the flag
    expect(!!includesLpFarmers(OTHER_KEY, holders({ knownSetup: true }))).toBe(false)
  })
})

describe('runSnapshot with the LP farmers', () => {
  const emptyScan: PolicyHolders = { policyId: ANGEL_POLICY, tokenCount: 0, fungibleTokenCount: 0, holderCount: 0, excluded: 0, holders: [] } as unknown as PolicyHolders

  beforeEach(() => {
    Object.values(api).forEach((group) => Object.values(group).forEach((fn) => fn.mockReset()))
    cswap.getFarmers.mockReset()
    api.policy.getHolders.mockResolvedValue(emptyScan)
    cswap.getFarmers.mockResolvedValue([{ stakeAddress: FARMER_KEY, walletAddress: FARMER_ADDR, tokensB: 40 }])
  })

  const withAmount = (s: AirdropSettings): AirdropSettings => ({ ...s, tokenId: 'lovelace', tokenAmount: { onChain: 100_000_000, display: 100, decimals: 6 } })

  it('pays the farmers when the known setup was chosen', async () => {
    const out = await runSnapshot(ANGEL_KEY, withAmount(knownSetupSettings(knownSetupFor(ANGEL_KEY)!)), () => {})
    expect(cswap.getFarmers).toHaveBeenCalledWith(ANGEL.lpTokens!.cswap)
    expect(out.map(({ stakeKey, address, payout }) => [stakeKey, address, payout])).toEqual([[FARMER_KEY, FARMER_ADDR, 100_000_000]])
  })

  it('never adds them for a regular Holders form, even from the known wallet with its policy', async () => {
    const s = withAmount({ ...knownSetupSettings(knownSetupFor(ANGEL_KEY)!), knownSetup: false })
    expect(await runSnapshot(ANGEL_KEY, s, () => {})).toEqual([])
    expect(cswap.getFarmers).not.toHaveBeenCalled()
  })
})
