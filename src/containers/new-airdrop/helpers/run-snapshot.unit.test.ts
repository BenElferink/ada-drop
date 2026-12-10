import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiRequestError } from '@/functions/getWithRetry'
import { bech32 } from 'bech32'
import type { KupoMatch } from '@/utils/kupo'
import type { AirdropSettings, PolicyHolders } from '@/@types'

const api = vi.hoisted(() => ({
  policy: { getData: vi.fn(), getHolders: vi.fn() },
  token: { getData: vi.fn(), getOwners: vi.fn() },
  wallet: { getData: vi.fn() },
  stakePool: { getDelegators: vi.fn() },
}))
vi.mock('@/utils/api', () => ({ default: api }))
vi.mock('@/utils/cswap', () => ({ default: { getFarmers: vi.fn() } }))

import { runSnapshot } from './run-snapshot'
import { addMatch, pageByStakeKey, summarizePolicyHolders, type PolicyHoldings } from '@/functions/backend/policyHolders'
import { decodeShelleyAddress } from '@/functions/backend/decodeShelleyAddress'
import { INIT_AIRDROP_SETTINGS, INIT_POLICY_SETTINGS, POLICY_SCAN_UNAVAILABLE } from '@/constants'
import { AirdropMethodType } from '@/@types'

const POLICY = 'ab'.repeat(28)
const token = (name: string) => POLICY + Buffer.from(name).toString('hex')

// Mainnet Shelley addresses built from simple credentials (CIP-19 headers)
const cred = (n: number) => Array.from({ length: 28 }, (_, i) => (n * 7 + i) % 256)
const address = (header: number, payment: number, stake?: number) =>
  bech32.encode('addr', bech32.toWords([header, ...cred(payment), ...(stake === undefined ? [] : cred(stake))]), 1023)
const base = (payment: number, stake: number) => address(0x01, payment, stake)

const A1 = base(1, 100) // stake key A, two addresses
const A2 = base(2, 100)
const B = base(3, 200)
const C = base(4, 300) // blacklisted stake key
const D = base(5, 400) // holds only fungible dust
const ENTERPRISE = address(0x61, 6)
const SCRIPT = address(0x71, 7)
const stakeOf = (addr: string) => decodeShelleyAddress(addr)!.stakeAddress

// Tokens in policy (mint) order; FUNGIBLE has 2 decimals, so amounts under 100 floor to 0 whole tokens
const NFTS = ['Nft1', 'Nft2', 'Nft3', 'Nft4', 'Nft5', 'Nft6'].map(token)
const FUNGIBLE = token('Coin')
const BLACKLISTED_TOKEN = NFTS[5]
const REFERENCE = POLICY + '000643b0' + Buffer.from('Coin').toString('hex') // CIP-68 label 100, held by a wallet

// Unspent outputs: [address, slot, output index, { tokenId: quantity }]
const OUTPUTS: [string, number, number, Record<string, number>][] = [
  [A1, 10, 0, { [NFTS[0]]: 1, [FUNGIBLE]: 250 }],
  [A2, 20, 0, { [NFTS[1]]: 1 }],
  [A1, 30, 1, { [NFTS[2]]: 1 }],
  [B, 15, 0, { [NFTS[3]]: 1, [FUNGIBLE]: 1000 }],
  [B, 40, 2, { [FUNGIBLE]: 150 }],
  [C, 12, 0, { [NFTS[4]]: 1 }],
  [D, 50, 0, { [FUNGIBLE]: 99 }],
  [ENTERPRISE, 5, 0, { [FUNGIBLE]: 500 }],
  [SCRIPT, 6, 0, { [NFTS[5]]: 1, [FUNGIBLE]: 400 }],
  [D, 2, 0, { [REFERENCE]: 1 }],
]

const matches: KupoMatch[] = OUTPUTS.map(([addr, slot, outputIndex, assets]) => ({
  transaction_id: `${slot}`,
  output_index: outputIndex,
  address: addr,
  value: { coins: 2_000_000, assets: Object.fromEntries(Object.entries(assets).map(([id, q]) => [`${POLICY}.${id.slice(56)}`, q])) },
  created_at: { slot_no: slot, header_hash: 'h' },
}))

const supply = (tokenId: string) => OUTPUTS.reduce((s, [, , , assets]) => s + (assets[tokenId] || 0), 0)
const decimals = (tokenId: string) => (tokenId === FUNGIBLE ? 2 : 0)

/** The per-token routes, as the Blockfrost API answers them (owners in earliest-output order, per address). */
const perTokenApi = () => {
  api.policy.getData.mockResolvedValue({
    policyId: POLICY,
    tokens: [...NFTS, FUNGIBLE, REFERENCE].map((tokenId) => ({ tokenId, isFungible: supply(tokenId) > 1, tokenAmount: { onChain: supply(tokenId), decimals: decimals(tokenId), display: 0 } })),
  })
  api.token.getData.mockImplementation(async (tokenId: string) => ({ tokenId, tokenAmount: { onChain: supply(tokenId), decimals: decimals(tokenId), display: 0 } }))
  api.token.getOwners.mockImplementation(async (tokenId: string, { page }: { page: number }) => {
    if (page > 1) return { tokenId, page, owners: [] }
    const byAddress = new Map<string, { quantity: number; key: [number, number] }>()
    for (const [addr, slot, out, assets] of OUTPUTS) {
      if (!assets[tokenId]) continue
      const e = byAddress.get(addr)
      if (!e) byAddress.set(addr, { quantity: assets[tokenId], key: [slot, out] })
      else {
        e.quantity += assets[tokenId]
        if (slot < e.key[0] || (slot === e.key[0] && out < e.key[1])) e.key = [slot, out]
      }
    }
    const owners = [...byAddress.entries()]
      .sort(([, a], [, b]) => a.key[0] - b.key[0] || a.key[1] - b.key[1])
      .map(([addr, { quantity }]) => {
        const decoded = decodeShelleyAddress(addr)!
        return { quantity, stakeKey: decoded.stakeAddress, addresses: [{ address: addr, isScript: decoded.isScript }] }
      })
    return { tokenId, page, owners }
  })
}

/** The one-scan route, built with the server's own aggregation and paging (one stake key a page, to page several times). */
const scanApi = () => {
  const holdings: PolicyHoldings = { tokens: [], addresses: new Map(), outputs: matches.length }
  const index = new Map<string, number>()
  matches.forEach((m) => addMatch(holdings, index, POLICY, m))

  api.policy.getHolders.mockImplementation(async (policyId: string, { after, excludeTokens = [] }: { after?: string; excludeTokens?: string[] }) => {
    const summary = await summarizePolicyHolders(holdings, {
      excludeTokens: new Set(excludeTokens),
      decimals: new Map([[FUNGIBLE, 2]]),
      lookupAddress: async () => ({ stakeAddress: '', isScript: false }),
    })
    const result: PolicyHolders = {
      policyId,
      tokenCount: summary.tokenCount,
      fungibleTokenCount: summary.fungibleTokenCount,
      holderCount: summary.holders.length,
      excluded: summary.excluded,
      ...pageByStakeKey(summary.holders, after, 1),
    }
    return result
  })
}

const settings = (policy: Partial<AirdropSettings['policies'][number]> = {}): AirdropSettings => ({
  ...structuredClone(INIT_AIRDROP_SETTINGS),
  airdropMethod: AirdropMethodType.Holders,
  tokenId: 'lovelace',
  tokenAmount: { onChain: 1_000_000_000, display: 1000, decimals: 6 },
  policies: [{ ...structuredClone(INIT_POLICY_SETTINGS), policyId: POLICY, ...policy }],
  blacklistWallets: [stakeOf(C)],
  blacklistTokens: [BLACKLISTED_TOKEN],
})

const run = (s: AirdropSettings) => runSnapshot('', s, () => {})

describe('runSnapshot: one policy scan vs token by token', () => {
  beforeEach(() => {
    Object.values(api).forEach((group) => Object.values(group).forEach((fn) => fn.mockReset()))
  })

  it.each([
    ['plain holders', {}],
    ['whale options', { withWhales: true, whaleOptions: [{ shouldStack: true, groupSize: 2, amount: 5 }] }],
  ])('pays the same stake keys, amounts and addresses (%s)', async (_label, policy) => {
    perTokenApi()
    api.policy.getHolders.mockRejectedValue(new ApiRequestError(POLICY_SCAN_UNAVAILABLE, 501, false))
    const tokenByToken = await run(settings(policy))
    expect(api.token.getOwners).toHaveBeenCalled()

    Object.values(api).forEach((group) => Object.values(group).forEach((fn) => fn.mockReset()))
    scanApi()
    const scanned = await run(settings(policy))
    expect(api.policy.getData).not.toHaveBeenCalled()
    expect(api.token.getOwners).not.toHaveBeenCalled()
    // one stake key a page: A, B, C (blacklisted) and D (dust)
    expect(api.policy.getHolders.mock.calls.map(([, { after }]) => after)).toEqual([undefined, ...Array(3).fill(expect.stringMatching(/^stake1/))])

    expect(scanned).toEqual(tokenByToken)
    // A: 2 NFTs + 2 whole coins (250 → 2); B: 1 NFT + 11 coins (1000 + 150 → 10 + 1, floored per address)
    // C blacklisted, D's 99 floors to 0 and its CIP-68 reference token doesn't count, enterprise and script holders excluded, token 6 blacklisted
    expect(scanned.map((r) => [r.stakeKey, r.address])).toEqual([
      [stakeOf(B), B],
      [stakeOf(A1), A1],
    ])
  })

  it('asks the scan to leave out blacklisted tokens of the policy only', async () => {
    scanApi()
    await run({ ...settings(), blacklistTokens: [BLACKLISTED_TOKEN, 'cd'.repeat(28) + '00'] })
    expect(api.policy.getHolders).toHaveBeenCalledWith(POLICY, { after: undefined, excludeTokens: [BLACKLISTED_TOKEN] })
  })

  it('lists tokens one by one when traits or ranks are on', async () => {
    perTokenApi()
    api.token.getData.mockImplementation(async (tokenId: string) => ({ tokenId, attributes: {}, tokenAmount: { onChain: supply(tokenId), decimals: decimals(tokenId), display: 0 } }))
    await run(settings({ withTraits: true, traitOptions: [{ category: 'eyes', trait: 'laser', amount: 1 }] }))
    expect(api.policy.getHolders).not.toHaveBeenCalled()
    expect(api.policy.getData).toHaveBeenCalled()
  })

  // #182: decided by the status, never the body text
  it('falls back to token by token only on a 501, whatever its text', async () => {
    perTokenApi()
    api.policy.getHolders.mockRejectedValue(new ApiRequestError('scan not available here', 501, false))
    await run(settings())
    expect(api.policy.getData).toHaveBeenCalled()
  })

  it('surfaces an error with the scan-unavailable text but another status', async () => {
    const error = new ApiRequestError(POLICY_SCAN_UNAVAILABLE, 500, false)
    api.policy.getHolders.mockRejectedValue(error)
    await expect(run(settings())).rejects.toBe(error)
    api.policy.getHolders.mockRejectedValue(POLICY_SCAN_UNAVAILABLE)
    await expect(run(settings())).rejects.toBe(POLICY_SCAN_UNAVAILABLE)
    expect(api.policy.getData).not.toHaveBeenCalled()
  })

  it('surfaces scan errors instead of silently falling back', async () => {
    api.policy.getHolders.mockRejectedValue(`Too many holders to list for policy ${POLICY}`)
    await expect(run(settings())).rejects.toBe(`Too many holders to list for policy ${POLICY}`)
    expect(api.policy.getData).not.toHaveBeenCalled()
  })
})

describe('#133 snapshot point amounts are exact base units', () => {
  beforeEach(() => {
    Object.values(api).forEach((group) => Object.values(group).forEach((fn) => fn.mockReset()))
    perTokenApi()
    api.policy.getHolders.mockRejectedValue(new ApiRequestError(POLICY_SCAN_UNAVAILABLE, 501, false))
    // every NFT has the trait and a rank; the token to send has 2 decimals and no share, so only points are paid
    api.policy.getData.mockImplementation(async () => ({
      policyId: POLICY,
      tokens: [...NFTS, FUNGIBLE, REFERENCE].map((tokenId, i) => ({
        tokenId,
        isFungible: supply(tokenId) > 1,
        rarityRank: i + 1,
        tokenAmount: { onChain: supply(tokenId), decimals: decimals(tokenId), display: 0 },
      })),
    }))
    api.token.getData.mockImplementation(async (tokenId: string) => ({
      tokenId,
      attributes: { eyes: 'laser' },
      tokenAmount: { onChain: supply(tokenId), decimals: decimals(tokenId), display: 0 },
    }))
  })

  const pointsOnly = (policy: Partial<AirdropSettings['policies'][number]>) => ({
    ...settings(policy),
    tokenAmount: { onChain: 0, display: 0, decimals: 2 },
  })
  const payouts = async (policy: Partial<AirdropSettings['policies'][number]>) =>
    Object.fromEntries((await run(pointsOnly(policy))).map((r) => [r.stakeKey, r.payout]))

  // 0.29 × 100 is 28.999999999999996 and 0.57 × 100 is 56.99999999999999: the old conversion floored both a unit low
  it('a trait worth 0.29 pays 29 per matching NFT', async () => {
    expect(await payouts({ withTraits: true, traitOptions: [{ category: 'eyes', trait: 'laser', amount: 0.29 }] })).toEqual({
      [stakeOf(A1)]: 3 * 29,
      [stakeOf(B)]: 29,
    })
  })

  it('a rank range worth 0.57 pays 57 per ranked NFT', async () => {
    expect(await payouts({ withRanks: true, rankOptions: [{ minRange: 1, maxRange: 100, amount: 0.57 }] })).toEqual({
      [stakeOf(A1)]: 3 * 57,
      [stakeOf(B)]: 57,
    })
  })

  it('a whale group worth 0.29 pays 29, or 29 per group when stacked', async () => {
    expect(await payouts({ withWhales: true, whaleOptions: [{ shouldStack: false, groupSize: 1, amount: 0.29 }] })).toEqual({
      [stakeOf(A1)]: 29,
      [stakeOf(B)]: 29,
    })
    expect(await payouts({ withWhales: true, whaleOptions: [{ shouldStack: true, groupSize: 1, amount: 0.29 }] })).toEqual({
      [stakeOf(A1)]: 3 * 29,
      [stakeOf(B)]: 29,
    })
  })

  it('traits, ranks and whales together add up to the exact base-unit total', async () => {
    const all = await payouts({
      withTraits: true,
      traitOptions: [{ category: 'eyes', trait: 'laser', amount: 0.29 }],
      withRanks: true,
      rankOptions: [{ minRange: 1, maxRange: 100, amount: 0.57 }],
      withWhales: true,
      whaleOptions: [{ shouldStack: false, groupSize: 1, amount: 0.29 }],
    })
    expect(all).toEqual({ [stakeOf(A1)]: 3 * 29 + 3 * 57 + 29, [stakeOf(B)]: 29 + 57 + 29 })
    expect(Object.values(all).reduce((a, b) => a + b, 0)).toBe(402)
  })

  it('amounts that were already exact are unchanged (whole points, 0.5, 6 decimals)', async () => {
    const run6 = async (amount: number) =>
      Object.fromEntries(
        (await run({ ...pointsOnly({ withTraits: true, traitOptions: [{ category: 'eyes', trait: 'laser', amount }] }), tokenAmount: { onChain: 0, display: 0, decimals: 6 } })).map((r) => [
          r.stakeKey,
          r.payout,
        ]),
      )
    expect(await run6(5)).toEqual({ [stakeOf(A1)]: 15_000_000, [stakeOf(B)]: 5_000_000 })
    expect(await run6(0.5)).toEqual({ [stakeOf(A1)]: 1_500_000, [stakeOf(B)]: 500_000 })
  })
})
