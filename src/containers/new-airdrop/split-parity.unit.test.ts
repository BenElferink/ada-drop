// #93 parity: the old single "Holder Snapshot" form vs the split flows (NFT Holders, Token Holders, Stake Pool Delegators,
// Custom List). Each old option combination must be reachable, give the same snapshot settings and the same snapshot output.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AirdropSettings, PolicyHolders, PolicyRankOptions, PolicySettings, PolicyTraitOptions, PolicyWhaleOptions } from '@/@types'

const api = vi.hoisted(() => ({
  policy: { getData: vi.fn(), getHolders: vi.fn() },
  token: { getData: vi.fn(), getOwners: vi.fn() },
  wallet: { getData: vi.fn() },
  stakePool: { getDelegators: vi.fn() },
}))
vi.mock('@/utils/api', () => ({ default: api }))
vi.mock('@/utils/cswap', () => ({ default: { getFarmers: vi.fn() } }))

import { runSnapshot } from './helpers/run-snapshot'
import { showsWeight, toPolicySettings } from './helpers/policy-settings'
import { FLOWS, flowOf, holderKindOf } from './flows'
import { INIT_AIRDROP_SETTINGS, INIT_POLICY_SETTINGS } from '@/constants'
import { AirdropMethodType } from '@/@types'

type Policy = PolicySettings['policies'][number]

// ---------- the old build, copied verbatim ----------

/** `Policies.getData().policies` of the old Holder Snapshot step (main @e238413, unchanged through the Console rebuild). */
const oldPoliciesGetData = (policies: Policy[]): Policy[] =>
  policies
    .filter(({ policyId }) => !!policyId)
    .map((obj) => {
      let traitOptions: PolicyTraitOptions[] = []
      if (obj.withTraits && obj.traitOptions) {
        traitOptions = obj.traitOptions.filter((obj) => !!obj.category && !!obj.trait && !!obj.amount)
      }

      let rankOptions: PolicyRankOptions[] = []
      if (obj.withRanks && obj.rankOptions) {
        rankOptions = obj.rankOptions.filter((obj) => !!obj.minRange && !!obj.maxRange && !!obj.amount)
      }

      let whaleOptions: PolicyWhaleOptions[] = []
      if (obj.withWhales && obj.whaleOptions) {
        whaleOptions = obj.whaleOptions.filter((obj) => !!obj.groupSize && !!obj.amount)
      }

      return {
        ...obj,
        withTraits: !!traitOptions.length,
        traitOptions,
        withRanks: !!rankOptions.length,
        rankOptions,
        withWhales: !!whaleOptions.length,
        whaleOptions,
      }
    })

/** The old shell's step table, Back locks and Finish step (`index.tsx` before #93). */
const OLD_FLOWS = {
  holders: { steps: ['Airdrop Method', 'Choose Token', 'Policy IDs', 'Blacklist', 'Run Snapshot', 'Run Payout'], backLocked: [5, 6], finish: 6 },
  delegators: { steps: ['Airdrop Method', 'Choose Token', 'Stake Pools', 'Blacklist', 'Run Snapshot', 'Run Payout'], backLocked: [5, 6], finish: 6 },
  custom: { steps: ['Airdrop Method', 'Choose Token', 'Load File', 'Run Payout'], backLocked: [4], finish: 4 },
}

// ---------- a small chain: two NFT collections, two fungible tokens, one mixed policy ----------

const hex = (s: string) => Buffer.from(s).toString('hex')
const P = { nftA: 'a1'.repeat(28), nftB: 'b2'.repeat(28), ftC: 'c3'.repeat(28), ftD: 'd4'.repeat(28), mixed: 'e5'.repeat(28), ftE: 'f6'.repeat(28) }
const stake = (n: number) => `stake1u${String(n).padStart(52, '0')}`
const addr = (n: number) => `addr1q${String(n).padStart(92, '0')}`

interface ChainToken {
  tokenId: string
  isFungible: boolean
  decimals: number
  attributes: Record<string, string>
  rarityRank?: number
  owners: { who: number; quantity: number }[] // quantity on-chain
}

const nft = (policy: string, name: string, who: number, attributes: Record<string, string>, rarityRank: number): ChainToken => ({
  tokenId: policy + hex(name),
  isFungible: false,
  decimals: 0,
  attributes,
  rarityRank,
  owners: [{ who, quantity: 1 }],
})
const ft = (policy: string, name: string, decimals: number, owners: ChainToken['owners']): ChainToken => ({
  tokenId: policy + hex(name),
  isFungible: true,
  decimals,
  attributes: {},
  owners,
})

const CHAIN: Record<string, ChainToken[]> = {
  [P.nftA]: [
    nft(P.nftA, 'A1', 1, { eyewear: '3D Glasses', background: 'Red' }, 3),
    nft(P.nftA, 'A2', 1, { eyewear: 'None', background: 'Blue' }, 50),
    nft(P.nftA, 'A3', 1, { eyewear: '3D Glasses', background: 'Blue' }, 120),
    nft(P.nftA, 'A4', 2, { eyewear: 'Monocle', background: 'Red' }, 7),
    nft(P.nftA, 'A5', 3, { eyewear: '3d glasses', background: 'Green' }, 999),
    nft(P.nftA, 'A6', 4, { eyewear: 'None', background: 'Red' }, 400),
    nft(P.nftA, 'A7', 1, { eyewear: 'None', background: 'Red' }, 401),
  ],
  [P.nftB]: [
    nft(P.nftB, 'B1', 2, { hat: 'Crown' }, 1),
    nft(P.nftB, 'B2', 5, { hat: 'Cap' }, 2),
    nft(P.nftB, 'B3', 5, { hat: 'Crown' }, 3),
  ],
  [P.ftC]: [
    ft(P.ftC, 'COIN', 6, [
      { who: 1, quantity: 1_500_000_000 },
      { who: 2, quantity: 250_000_000 },
      { who: 6, quantity: 9_000_000_000 },
    ]),
  ],
  [P.ftD]: [
    ft(P.ftD, 'DROP', 0, [
      { who: 3, quantity: 40 },
      { who: 6, quantity: 7 },
    ]),
    ft(P.ftD, 'DROP2', 2, [{ who: 4, quantity: 1234 }]),
  ],
  [P.mixed]: [nft(P.mixed, 'M1', 2, { kind: 'Gold' }, 1), ft(P.mixed, 'MCOIN', 3, [{ who: 1, quantity: 50_000 }, { who: 5, quantity: 2_000 }])],
  // 8 units held, 7 by one wallet: the old form's weight 3 lost a lovelace to floating-point rounding
  [P.ftE]: [
    ft(P.ftE, 'EIGHT', 0, [
      { who: 7, quantity: 7 },
      { who: 8, quantity: 1 },
    ]),
  ],
}
const tokenById = new Map(Object.values(CHAIN).flatMap((ts) => ts.map((t) => [t.tokenId, t] as const)))

const human = (quantity: number, decimals: number) => quantity / 10 ** decimals

const mockChain = () => {
  // One server scan per policy (plain and whale policies), in stake-key order, minus excluded tokens
  api.policy.getHolders.mockImplementation(async (policyId: string, { excludeTokens = [] }: { after?: string; excludeTokens?: string[] }) => {
    const byStake = new Map<string, { stakeKey: string; address: string; nfts: number; fungibleAmount: number }>()
    for (const t of CHAIN[policyId] || []) {
      if (excludeTokens.includes(t.tokenId)) continue
      for (const { who, quantity } of t.owners) {
        const h = byStake.get(stake(who)) || { stakeKey: stake(who), address: addr(who), nfts: 0, fungibleAmount: 0 }
        if (t.isFungible) h.fungibleAmount += Math.floor(human(quantity, t.decimals))
        else h.nfts += quantity
        byStake.set(h.stakeKey, h)
      }
    }
    const holders = [...byStake.values()].sort((a, b) => (a.stakeKey < b.stakeKey ? -1 : 1))
    const result: PolicyHolders = {
      policyId,
      tokenCount: CHAIN[policyId].length,
      fungibleTokenCount: CHAIN[policyId].filter((t) => t.isFungible).length,
      holderCount: holders.length,
      excluded: { scriptAddresses: 0, noStakeKey: 0, notShelley: 0, excludedTokens: excludeTokens.length },
      holders,
      next: null,
    }
    return result
  })
  // Token by token (trait and rank policies)
  api.policy.getData.mockImplementation(async (policyId: string) => ({
    policyId,
    tokens: CHAIN[policyId].map((t) => ({
      tokenId: t.tokenId,
      isFungible: t.isFungible,
      tokenAmount: { onChain: t.owners.reduce((a, o) => a + o.quantity, 0), display: 0, decimals: t.decimals },
      tokenName: { onChain: '', display: '', ticker: '' },
      rarityRank: t.rarityRank,
    })),
  }))
  api.token.getData.mockImplementation(async (tokenId: string) => {
    const t = tokenById.get(tokenId)!
    return { tokenId, isFungible: t.isFungible, tokenAmount: { onChain: 0, display: 0, decimals: t.decimals }, attributes: t.attributes }
  })
  api.token.getOwners.mockImplementation(async (tokenId: string, { page }: { page: number }) => ({
    tokenId,
    page,
    owners:
      page === 1
        ? tokenById.get(tokenId)!.owners.map(({ who, quantity }) => ({ quantity, stakeKey: stake(who), addresses: [{ address: addr(who), isScript: false }] }))
        : [],
  }))
  // Pool delegators
  const POOLS: Record<string, [number, number][]> = {
    pool1aaa: [
      [11, 5_000_000_000],
      [12, 120_000_000],
      [13, 0],
    ],
    pool1bbb: [
      [14, 77_000_000_000],
      [15, 1_000_000],
    ],
  }
  api.stakePool.getDelegators.mockImplementation(async (poolId: string, { page }: { page: number }) => ({
    poolId,
    page,
    delegators: page === 1 ? POOLS[poolId].map(([who, delegatedLovelaces]) => ({ stakeKey: stake(who), delegatedLovelaces })) : [],
  }))
  api.wallet.getData.mockImplementation(async (stakeKey: string) => ({ stakeKey, addresses: [{ address: stakeKey.replace('stake1u', 'addr1q'), isScript: false }] }))
}

// ---------- old option combinations ----------

const policy = (policyId: string, extra: Partial<Policy> = {}): Policy => ({ ...structuredClone(INIT_POLICY_SETTINGS), policyId, ...extra })
const traits = (...rows: [string, string, number][]) => ({ withTraits: true, traitOptions: rows.map(([category, trait, amount]) => ({ category, trait, amount })) })
const ranks = (...rows: [number, number, number][]) => ({ withRanks: true, rankOptions: rows.map(([minRange, maxRange, amount]) => ({ minRange, maxRange, amount })) })
const whales = (...rows: [number, number, boolean][]) => ({
  withWhales: true,
  whaleOptions: rows.map(([groupSize, amount, shouldStack]) => ({ groupSize, amount, shouldStack })),
})

/** Every policy-step option and combination the old form allowed, as typed (with the empty rows the form keeps). */
const HOLDER_CASES: Record<string, Policy[]> = {
  'one NFT policy': [policy(P.nftA)],
  'one NFT policy, weight 3': [policy(P.nftA, { weight: 3 })],
  'NFT weight 0 (points only)': [policy(P.nftA, { weight: 0, ...traits(['Eyewear', '3D Glasses', 5]) })],
  'two NFT policies, weights 2 and 1': [policy(P.nftA, { weight: 2 }), policy(P.nftB)],
  'traits (case-insensitive match, incomplete row dropped)': [policy(P.nftA, traits(['Eyewear', '3D GLASSES', 5], ['Background', 'Red', 2], ['Hat', '', 9]))],
  'ranks (row with min 0 dropped)': [policy(P.nftA, ranks([1, 10, 20], [11, 500, 3], [0, 5, 100]))],
  'whales stackable': [policy(P.nftA, whales([2, 10, true]))],
  'whales non-stackable, two groups': [policy(P.nftA, whales([2, 10, false], [4, 50, false]))],
  'whale row without amount dropped': [policy(P.nftA, whales([2, 0, true], [3, 7, true]))],
  'traits + ranks + whales on one policy': [policy(P.nftA, { ...traits(['Eyewear', '3D Glasses', 5]), ...ranks([1, 100, 2]), ...whales([3, 4, true]) })],
  'points toggled on but left empty': [policy(P.nftA, { withTraits: true, withRanks: true, withWhales: true })],
  'points toggled off keep their rows hidden': [policy(P.nftA, { ...traits(['Eyewear', '3D Glasses', 5]), withTraits: false })],
  'two NFT policies, points on the second': [policy(P.nftA), policy(P.nftB, { weight: 2, ...traits(['Hat', 'Crown', 1]) })],
  'one fungible token': [policy(P.ftC)],
  'one fungible token, weight 5': [policy(P.ftC, { weight: 5 })],
  'two fungible tokens, weights 1 and 4': [policy(P.ftC), policy(P.ftD, { weight: 4 })],
  'two fungible tokens, one weight 0': [policy(P.ftC, { weight: 0 }), policy(P.ftD)],
  'mixed NFT + token policies': [policy(P.nftA, { weight: 2 }), policy(P.ftC)],
  'mixed NFT (with points) + token policies': [policy(P.nftB, traits(['Hat', 'Crown', 3])), policy(P.ftD, { weight: 2 })],
  'policy holding NFTs and a token': [policy(P.mixed)],
  'empty trailing row': [policy(P.ftC), policy('')],
}

const BLACKLISTS: Record<string, Pick<AirdropSettings, 'blacklistWallets' | 'blacklistTokens'>> = {
  'no blacklist': { blacklistWallets: [], blacklistTokens: [] },
  'wallet blacklisted': { blacklistWallets: [stake(1)], blacklistTokens: [] },
  'asset blacklisted': { blacklistWallets: [], blacklistTokens: [P.nftA + hex('A1'), P.ftD + hex('DROP2')] },
  'wallet + asset blacklisted': { blacklistWallets: [stake(6)], blacklistTokens: [P.nftA + hex('A4')] },
}

const TOKEN = { tokenId: 'lovelace', tokenName: { onChain: 'lovelace', display: 'ADA', ticker: 'ADA' }, tokenAmount: { onChain: 1_000_000_000, display: 1000, decimals: 6 }, thumb: '' }

/** What the old shell handed to the snapshot after the policies + blacklist steps. */
const oldHolderSettings = (policies: Policy[], blacklist: (typeof BLACKLISTS)[string]): AirdropSettings => ({
  ...structuredClone(INIT_AIRDROP_SETTINGS),
  ...TOKEN,
  airdropMethod: 'Holder Snapshot' as AirdropMethodType,
  policies: oldPoliciesGetData(structuredClone(policies)),
  ...blacklist,
})

const newHolderSettings = (method: AirdropMethodType, policies: Policy[], blacklist: (typeof BLACKLISTS)[string]): AirdropSettings => ({
  ...structuredClone(INIT_AIRDROP_SETTINGS),
  ...TOKEN,
  airdropMethod: method,
  policies: toPolicySettings(structuredClone(policies), holderKindOf(method)!),
  ...blacklist,
})

/** The snapshot never reads the method; strip it so old and new settings compare field by field. */
const withoutMethod = ({ airdropMethod: _, ...rest }: AirdropSettings) => rest

const usesPoints = (policies: Policy[]) => oldPoliciesGetData(policies).some((p) => p.withTraits || p.withRanks || p.withWhales)

const snapshot = (s: AirdropSettings) => runSnapshot('', s, () => {})

beforeEach(() => {
  Object.values(api).forEach((group) => Object.values(group).forEach((fn) => fn.mockReset()))
  mockChain()
})

describe('NFT Holders reproduces every old Holder Snapshot combination exactly', () => {
  for (const [name, policies] of Object.entries(HOLDER_CASES)) {
    for (const [bl, blacklist] of Object.entries(BLACKLISTS)) {
      it(`${name} · ${bl}`, async () => {
        const before = oldHolderSettings(policies, blacklist)
        const after = newHolderSettings(AirdropMethodType.NftHolders, policies, blacklist)

        expect(withoutMethod(after)).toEqual(withoutMethod(before))
        const out = await snapshot(after)
        expect(out).toEqual(await snapshot(before))
        expect(out.length).toBeGreaterThan(0)
      })
    }
  }
})

describe('Token Holders gives the same snapshot for every old combination without points', () => {
  const tokenCases = Object.entries(HOLDER_CASES).filter(([, policies]) => !usesPoints(policies))

  it('covers the token cases', () => expect(tokenCases.length).toBeGreaterThanOrEqual(8))

  for (const [name, policies] of tokenCases) {
    for (const [bl, blacklist] of Object.entries(BLACKLISTS)) {
      it(`${name} · ${bl}`, async () => {
        const before = oldHolderSettings(policies, blacklist)
        const after = newHolderSettings(AirdropMethodType.TokenHolders, policies, blacklist)
        const entered = policies.filter((p) => !!p.policyId).length

        if (entered >= 2) expect(withoutMethod(after)).toEqual(withoutMethod(before))
        else expect(withoutMethod(after)).toEqual(withoutMethod({ ...before, policies: before.policies.map((p) => ({ ...p, weight: 1 })) }))

        const out = await snapshot(after)
        const old = await snapshot(before)
        // a lone policy at weight 0 paid nobody before; with weight hidden it pays by holdings (weight 1)
        if (entered === 1 && before.policies[0].weight === 0) expect(old).toEqual([])
        else expect(out).toEqual(old)
      })
    }
  }

  // A lone policy's weight cancels out mathematically (held × amount / (total × w) × w), but the old form computed it in
  // floating point and floored, so a weight other than 1 could pay 1 base unit less. Token Holders uses weight 1: the exact
  // share, never more than the old form plus that lost unit, and never more than the total.
  it.each([0.5, 1, 2, 3, 7, 100, 12345])('a single-policy token airdrop at weight %s pays the weight-1 share', async (weight) => {
    for (const policyId of [P.ftC, P.ftD, P.mixed, P.ftE]) {
      for (const blacklist of Object.values(BLACKLISTS)) {
        const old = await snapshot(oldHolderSettings([policy(policyId, { weight })], blacklist))
        const atOne = await snapshot(oldHolderSettings([policy(policyId, { weight: 1 })], blacklist))
        const viaFlow = await snapshot(newHolderSettings(AirdropMethodType.TokenHolders, [policy(policyId, { weight })], blacklist))
        expect(viaFlow).toEqual(atOne)
        expect(viaFlow.length).toBeGreaterThan(0)
        expect(viaFlow.map((r) => r.stakeKey).sort()).toEqual(old.map((r) => r.stakeKey).sort())
        for (const r of viaFlow) {
          const before = old.find((o) => o.stakeKey === r.stakeKey)!.payout
          expect(r.payout - before).toBeGreaterThanOrEqual(0)
          expect(r.payout - before).toBeLessThanOrEqual(1)
        }
        expect(viaFlow.reduce((a, r) => a + r.payout, 0)).toBeLessThanOrEqual(TOKEN.tokenAmount.onChain)
      }
    }
  })

  it('pins the rounding case: 1 ADA over 8 units, 7 held, old weight 3', async () => {
    const oneAda = (s: AirdropSettings) => ({ ...s, tokenAmount: { onChain: 1_000_000, display: 1, decimals: 6 } })
    const old = await snapshot(oneAda(oldHolderSettings([policy(P.ftE, { weight: 3 })], BLACKLISTS['no blacklist'])))
    const viaFlow = await snapshot(oneAda(newHolderSettings(AirdropMethodType.TokenHolders, [policy(P.ftE, { weight: 3 })], BLACKLISTS['no blacklist'])))
    expect(old.find((r) => r.stakeKey === stake(7))!.payout).toBe(874_999)
    expect(viaFlow.find((r) => r.stakeKey === stake(7))!.payout).toBe(875_000)
    expect(viaFlow.find((r) => r.stakeKey === stake(8))!.payout).toBe(125_000)
  })

  it('a weight left at 0 by a removed second policy is reset, not hidden', () => {
    const [p] = toPolicySettings([policy(P.ftC, { weight: 0 }), policy('')], 'token')
    expect(p.weight).toBe(1)
  })

  it('never carries points, even if handed some', () => {
    const [p] = toPolicySettings([policy(P.ftC, { ...traits(['a', 'b', 1]), ...ranks([1, 2, 3]), ...whales([1, 2, true]) })], 'token')
    expect(p).toMatchObject({ withTraits: false, traitOptions: [], withRanks: false, rankOptions: [], withWhales: false, whaleOptions: [] })
  })
})

describe('Weight visibility', () => {
  it('NFT Holders always shows it; Token Holders only with 2+ policies', () => {
    expect([0, 1, 2, 3].map((n) => showsWeight('nft', n))).toEqual([true, true, true, true])
    expect([0, 1, 2, 3].map((n) => showsWeight('token', n))).toEqual([false, false, true, true])
  })
})

describe('Stake Pool Delegators and Custom List keep their settings and output', () => {
  it.each([
    ['one pool', ['pool1aaa'], []],
    ['two pools', ['pool1aaa', 'pool1bbb'], []],
    ['two pools, wallet blacklisted', ['pool1aaa', 'pool1bbb'], [stake(14)]],
  ])('%s', async (_, stakePools, blacklistWallets) => {
    // the step components and runSnapshot are unchanged; only the method value differs
    const base = { ...structuredClone(INIT_AIRDROP_SETTINGS), ...TOKEN, stakePools, blacklistWallets }
    const before = { ...base, airdropMethod: 'Delegator Snapshot' as AirdropMethodType }
    const after = { ...base, airdropMethod: AirdropMethodType.PoolDelegators }
    const out = await snapshot(after)
    expect(out).toEqual(await snapshot(before))
    expect(out.length).toBeGreaterThan(0)
  })
})

describe('Flow steps, Back locks and Finish match the old shell', () => {
  it('every method has a flow and step 1 lists all five', () => {
    expect(Object.keys(FLOWS).sort()).toEqual(
      [
        AirdropMethodType.NftHolders,
        AirdropMethodType.TokenHolders,
        AirdropMethodType.PoolDelegators,
        AirdropMethodType.DrepDelegators,
        AirdropMethodType.CustomList,
      ].sort()
    )
    expect(flowOf(AirdropMethodType.EMPTY)).toBeUndefined()
  })

  it.each([
    [AirdropMethodType.NftHolders, 'holders', 'NFT Policy IDs'],
    [AirdropMethodType.TokenHolders, 'holders', 'Token Policy IDs'],
    [AirdropMethodType.PoolDelegators, 'delegators', 'Stake Pools'],
    [AirdropMethodType.CustomList, 'custom', 'Load File'],
  ] as const)('%s follows the old %s flow', (method, old, step3) => {
    const flow = flowOf(method)!
    const expected = [...OLD_FLOWS[old].steps]
    expected[2] = step3
    expect(flow.steps).toEqual(expected)
    expect(flow.backLocked).toEqual(OLD_FLOWS[old].backLocked)
    expect(flow.steps.length).toBe(OLD_FLOWS[old].finish)
  })

  it('only the two holder flows use the policies step', () => {
    expect(Object.values(AirdropMethodType).map(holderKindOf)).toEqual([undefined, 'nft', 'token', undefined, undefined, undefined])
  })

  it('DRep Delegators (#94) follows the pool delegator flow with a DReps step', () => {
    const expected = [...OLD_FLOWS.delegators.steps]
    expected[2] = 'DReps'
    expect(flowOf(AirdropMethodType.DrepDelegators)).toEqual({ steps: expected, backLocked: OLD_FLOWS.delegators.backLocked })
  })
})
