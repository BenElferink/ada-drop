// #93 / #107 parity: the old single "Holder Snapshot" form vs today's flows (Token & NFT Holders, Stake Pool Delegators,
// DRep Delegators, Custom List). #93 split holders into NFT Holders and Token Holders; #107 merged them back into one flow
// whose policies step adapts to what each policy holds. Each old option combination must stay reachable, give the same
// snapshot settings and the same snapshot output; the one deliberate exception is pinned below.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AirdropSettings, PolicyHolders, PolicyKind, PolicyRankOptions, PolicySettings, PolicyTraitOptions, PolicyWhaleOptions } from '@/@types'

const api = vi.hoisted(() => ({
  policy: { getData: vi.fn(), getHolders: vi.fn() },
  token: { getData: vi.fn(), getOwners: vi.fn() },
  wallet: { getData: vi.fn() },
  stakePool: { getDelegators: vi.fn() },
}))
vi.mock('@/utils/api', () => ({ default: api }))
vi.mock('@/utils/cswap', () => ({ default: { getFarmers: vi.fn() } }))

import { runSnapshot } from './helpers/run-snapshot'
import { kindOfTokens, pointsPlacement, showsWeight, toPolicySettings, weightVisibility } from './helpers/policy-settings'
import { FLOWS, flowOf } from './flows'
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

/** What the policies step learns about each test policy: `kindOfTokens` over the tokens `api.policy.getData` returns. */
const detected = (policyId: string): PolicyKind => kindOfTokens(CHAIN[policyId] || [])
/** Before the lookup answers, or when it fails. */
const unknown = (): PolicyKind => 'unknown'

const newHolderSettings = (
  policies: Policy[],
  blacklist: (typeof BLACKLISTS)[string],
  kindOf: (policyId: string) => PolicyKind = detected
): AirdropSettings => ({
  ...structuredClone(INIT_AIRDROP_SETTINGS),
  ...TOKEN,
  airdropMethod: AirdropMethodType.Holders,
  policies: toPolicySettings(structuredClone(policies), kindOf),
  ...blacklist,
})

/** The snapshot never reads the method; strip it so old and new settings compare field by field. */
const withoutMethod = ({ airdropMethod: _, ...rest }: AirdropSettings) => rest

/** The one deliberate change: a lone token policy without points shows no Weight, and pays at weight 1. */
const hidesWeight = (policies: Policy[], kindOf: (policyId: string) => PolicyKind) => {
  const entered = policies.filter(({ policyId }) => !!policyId)
  return entered.length === 1 && !showsWeight(kindOf(entered[0].policyId), 1, entered[0])
}

const snapshot = (s: AirdropSettings) => runSnapshot('', s, () => {})

beforeEach(() => {
  Object.values(api).forEach((group) => Object.values(group).forEach((fn) => fn.mockReset()))
  mockChain()
})

describe('What the policies step detects', () => {
  it('reads a policy as NFTs, tokens or both from its tokens', () => {
    expect(kindOfTokens([])).toBe('unknown')
    expect(kindOfTokens([{ isFungible: false }, { isFungible: false }])).toBe('nft')
    expect(kindOfTokens([{ isFungible: true }])).toBe('token')
    expect(kindOfTokens([{ isFungible: false }, { isFungible: true }])).toBe('mixed')
    expect([P.nftA, P.nftB, P.ftC, P.ftD, P.mixed, P.ftE].map(detected)).toEqual(['nft', 'nft', 'token', 'token', 'mixed', 'token'])
  })

  it('never hides the points: open for NFT and mixed policies, collapsed for tokens and unknown policies', () => {
    expect((['nft', 'mixed', 'token', 'unknown'] as const).map(pointsPlacement)).toEqual(['open', 'open', 'collapsed', 'collapsed'])
  })

  it('shows Weight unless a lone token policy has no points on', () => {
    for (const kind of ['nft', 'mixed', 'unknown'] as const) {
      expect([0, 1, 2, 3].map((n) => showsWeight(kind, n, policy(P.nftA)))).toEqual([true, true, true, true])
    }
    expect([0, 1, 2, 3].map((n) => showsWeight('token', n, policy(P.ftC)))).toEqual([false, false, true, true])
    for (const points of [{ withTraits: true }, { withRanks: true }, { withWhales: true }]) {
      expect(showsWeight('token', 1, policy(P.ftC, points))).toBe(true)
    }
  })
})

describe('What the step shows is what it sends', () => {
  // the step renders Weight from weightVisibility, and toPolicySettings sends from it: typed where shown, 1 where hidden
  const kindOfs: Record<string, (policyId: string) => PolicyKind> = {
    detected,
    unknown,
    'all nft': () => 'nft',
    'all token': () => 'token',
    'all mixed': () => 'mixed',
  }
  for (const [label, kindOf] of Object.entries(kindOfs)) {
    it(`every combination, kinds ${label}`, () => {
      for (const policies of Object.values(HOLDER_CASES)) {
        const entered = policies.filter(({ policyId }) => !!policyId)
        const shown = weightVisibility(policies, kindOf).filter((_, i) => !!policies[i].policyId)
        const sent = toPolicySettings(structuredClone(policies), kindOf).map((p) => p.weight)
        expect(sent).toEqual(entered.map((p, i) => (shown[i] ? p.weight : 1)))
      }
    })
  }
})

describe('Token & NFT Holders reproduces every old Holder Snapshot combination', () => {
  it('changes only the lone-token cases, and only their hidden weight', () => {
    const changed = Object.entries(HOLDER_CASES)
      .filter(([, policies]) => hidesWeight(policies, detected))
      .map(([name]) => name)
    expect(changed).toEqual(['one fungible token', 'one fungible token, weight 5', 'empty trailing row'])
  })

  for (const [name, policies] of Object.entries(HOLDER_CASES)) {
    for (const [bl, blacklist] of Object.entries(BLACKLISTS)) {
      it(`${name} · ${bl}`, async () => {
        const before = oldHolderSettings(policies, blacklist)
        const after = newHolderSettings(policies, blacklist)

        // runSnapshot sorts whale groups in place: compare the settings before running it
        if (!hidesWeight(policies, detected)) {
          expect(withoutMethod(after)).toEqual(withoutMethod(before))
          const out = await snapshot(after)
          expect(out).toEqual(await snapshot(before))
          expect(out.length).toBeGreaterThan(0)
          return
        }

        // a lone token policy: the hidden weight is 1, the rest is the old settings
        const atOne = { ...before, policies: before.policies.map((p) => ({ ...p, weight: 1 })) }
        expect(withoutMethod(after)).toEqual(withoutMethod(atOne))
        const out = await snapshot(after)
        expect(out).toEqual(await snapshot(atOne))
        expect(out.length).toBeGreaterThan(0)
      })
    }
  }
})

describe('Until a policy is looked up (or when the lookup fails), every old combination is exact', () => {
  for (const [name, policies] of Object.entries(HOLDER_CASES)) {
    for (const [bl, blacklist] of Object.entries(BLACKLISTS)) {
      it(`${name} · ${bl}`, async () => {
        const before = oldHolderSettings(policies, blacklist)
        const after = newHolderSettings(policies, blacklist, unknown)
        expect(withoutMethod(after)).toEqual(withoutMethod(before))
        expect(await snapshot(after)).toEqual(await snapshot(before))
      })
    }
  }
})

describe('A wrong guess keeps every option', () => {
  // whatever a policy is taken for, its points reach the snapshot exactly as the old form sent them
  it.each(['nft', 'token', 'mixed', 'unknown'] as const)('every combination keeps its points when read as %s', (kind) => {
    for (const policies of Object.values(HOLDER_CASES)) {
      const noWeight = (ps: Policy[]) => ps.map(({ weight: _, ...rest }) => rest)
      expect(noWeight(toPolicySettings(structuredClone(policies), () => kind))).toEqual(noWeight(oldPoliciesGetData(structuredClone(policies))))
    }
  })

  it('a lone token policy with points keeps its weight, 0 (points only) included', () => {
    for (const weight of [0, 1, 3]) {
      const [p] = toPolicySettings([policy(P.ftC, { weight, ...whales([1, 2, true]) })], detected)
      expect(p.weight).toBe(weight)
    }
  })

  it('an NFT taken for a token pays the same: its weight cancels out alone', async () => {
    for (const weight of [1, 2, 3]) {
      const old = await snapshot(oldHolderSettings([policy(P.nftA, { weight })], BLACKLISTS['no blacklist']))
      const asToken = await snapshot(newHolderSettings([policy(P.nftA, { weight })], BLACKLISTS['no blacklist'], () => 'token'))
      expect(asToken.map((r) => r.stakeKey)).toEqual(old.map((r) => r.stakeKey))
      asToken.forEach((r, i) => expect(Math.abs(r.payout - old[i].payout)).toBeLessThanOrEqual(1))
    }
  })
})

describe('A lone token policy pays the exact weight-1 share', () => {
  // A lone policy's weight cancels out mathematically (held × amount / (total × w) × w), but the old form computed it in
  // floating point and floored, so a weight other than 1 could pay 1 base unit less. With Weight hidden the flow uses 1:
  // the exact share, never more than the old form plus that lost unit, and never more than the total. Weight 0 paid
  // nobody before (divider 0); hidden, it can only be a leftover from a removed second policy, so it pays by holdings.
  it.each([0, 0.5, 1, 2, 3, 7, 100, 12345])('at an old weight of %s', async (weight) => {
    for (const policyId of [P.ftC, P.ftD, P.ftE]) {
      for (const blacklist of Object.values(BLACKLISTS)) {
        const old = await snapshot(oldHolderSettings([policy(policyId, { weight })], blacklist))
        const atOne = await snapshot(oldHolderSettings([policy(policyId, { weight: 1 })], blacklist))
        const viaFlow = await snapshot(newHolderSettings([policy(policyId, { weight })], blacklist))
        expect(viaFlow).toEqual(atOne)
        expect(viaFlow.length).toBeGreaterThan(0)
        if (weight === 0) {
          expect(old).toEqual([])
          continue
        }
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
    const viaFlow = await snapshot(oneAda(newHolderSettings([policy(P.ftE, { weight: 3 })], BLACKLISTS['no blacklist'])))
    expect(old.find((r) => r.stakeKey === stake(7))!.payout).toBe(874_999)
    expect(viaFlow.find((r) => r.stakeKey === stake(7))!.payout).toBe(875_000)
    expect(viaFlow.find((r) => r.stakeKey === stake(8))!.payout).toBe(125_000)
  })

  it('a weight left at 0 by a removed second policy is reset, not hidden', () => {
    const [p] = toPolicySettings([policy(P.ftC, { weight: 0 }), policy('')], detected)
    expect(p.weight).toBe(1)
  })

  it('two token policies keep their weights as typed', () => {
    expect(toPolicySettings([policy(P.ftC, { weight: 0 }), policy(P.ftD, { weight: 4 })], detected).map((p) => p.weight)).toEqual([0, 4])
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
  it('every method has a flow and step 1 lists all four', () => {
    expect(Object.keys(FLOWS).sort()).toEqual(
      [AirdropMethodType.Holders, AirdropMethodType.PoolDelegators, AirdropMethodType.DrepDelegators, AirdropMethodType.CustomList].sort()
    )
    expect(Object.values(AirdropMethodType).filter((m) => m !== AirdropMethodType.EMPTY)).toHaveLength(4)
    expect(flowOf(AirdropMethodType.EMPTY)).toBeUndefined()
  })

  it.each([
    [AirdropMethodType.Holders, 'holders'],
    [AirdropMethodType.PoolDelegators, 'delegators'],
    [AirdropMethodType.CustomList, 'custom'],
  ] as const)('%s is the old %s flow', (method, old) => {
    const flow = flowOf(method)!
    expect(flow.steps).toEqual(OLD_FLOWS[old].steps)
    expect(flow.backLocked).toEqual(OLD_FLOWS[old].backLocked)
    expect(flow.steps.length).toBe(OLD_FLOWS[old].finish)
  })

  it('DRep Delegators (#94) follows the pool delegator flow with a DReps step', () => {
    const expected = [...OLD_FLOWS.delegators.steps]
    expected[2] = 'DReps'
    expect(flowOf(AirdropMethodType.DrepDelegators)).toEqual({ steps: expected, backLocked: OLD_FLOWS.delegators.backLocked })
  })
})
