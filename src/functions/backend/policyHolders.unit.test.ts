import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bech32 } from 'bech32'
import type { KupoMatch } from '@/utils/kupo'
import { addMatch, clearPolicyHoldingsCache, getPolicyHoldings, summarizePolicyHolders, type PolicyHoldings } from './policyHolders'

const POLICY = 'cd'.repeat(28)
const cred = (n: number) => Array.from({ length: 28 }, (_, i) => (n * 11 + i) % 256)
const base = (payment: number, stake: number) => bech32.encode('addr', bech32.toWords([0x01, ...cred(payment), ...cred(stake)]), 1023)
const POINTER = 'addr1gx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer5pnz75xxcrzqf96k'
const BYRON = 'Ae2tdPwUPEZFRbyhz3cpfC2CumGzNkFBN2L42rcUc2yjQpEkxDbkPodpMAi'

const match = (address: string, slot: number, outputIndex: number, assets: Record<string, number | bigint>): KupoMatch => ({
  transaction_id: `${slot}`,
  output_index: outputIndex,
  address,
  value: { coins: 1, assets },
  created_at: { slot_no: slot, header_hash: 'h' },
})

const holdingsOf = (matches: KupoMatch[]) => {
  const holdings: PolicyHoldings = { tokens: [], addresses: new Map(), outputs: matches.length }
  const index = new Map<string, number>()
  matches.forEach((m) => addMatch(holdings, index, POLICY, m))
  return holdings
}

const options = { excludeTokens: new Set<string>(), decimals: new Map<string, number>(), lookupAddress: vi.fn() }

describe('addMatch', () => {
  it('keeps only this policy, skips the empty asset name, and sums supply and per-address amounts exactly', () => {
    const big = 10n ** 18n
    const holdings = holdingsOf([
      match(base(1, 1), 5, 0, { [`${POLICY}.01`]: big, [POLICY]: 7, [`${'ef'.repeat(28)}.01`]: 3 }),
      match(base(1, 1), 3, 2, { [`${POLICY}.01`]: big }),
    ])

    expect(holdings.tokens).toEqual([{ id: `${POLICY}01`, supply: 2n * big }])
    expect(holdings.addresses.get(base(1, 1))).toEqual({ slot: 3, outputIndex: 2, holdings: new Map([[0, 2n * big]]) })
  })
})

describe('summarizePolicyHolders', () => {
  beforeEach(() => options.lookupAddress.mockReset())

  it('pays each stake key at its earliest address and floors fungible amounts per address', async () => {
    const holdings = holdingsOf([
      match(base(2, 9), 40, 0, { [`${POLICY}.01`]: 1 }),
      match(base(1, 9), 10, 0, { [`${POLICY}.02`]: 1, [`${POLICY}.ff`]: 199 }),
      match(base(3, 9), 20, 0, { [`${POLICY}.ff`]: 199 }),
    ])

    const { holders, tokenCount, fungibleTokenCount } = await summarizePolicyHolders(holdings, { ...options, decimals: new Map([[`${POLICY}ff`, 2]]) })

    expect(holders).toEqual([{ stakeKey: expect.stringMatching(/^stake1/), address: base(1, 9), nfts: 2, fungibleAmount: 2 }])
    expect([tokenCount, fungibleTokenCount]).toEqual([3, 1])
  })

  it('counts exclusions by reason and resolves pointer addresses through the lookup', async () => {
    options.lookupAddress.mockResolvedValue({ stakeAddress: 'stake1pointer', isScript: false })
    const script = bech32.encode('addr', bech32.toWords([0x71, ...cred(8)]), 1023)
    const enterprise = bech32.encode('addr', bech32.toWords([0x61, ...cred(9)]), 1023)
    const holdings = holdingsOf([
      match(script, 1, 0, { [`${POLICY}.01`]: 1 }),
      match(enterprise, 2, 0, { [`${POLICY}.02`]: 1 }),
      match(BYRON, 3, 0, { [`${POLICY}.03`]: 1 }),
      match(POINTER, 4, 0, { [`${POLICY}.04`]: 1 }),
      match(base(5, 5), 5, 0, { [`${POLICY}.05`]: 1 }),
    ])

    const summary = await summarizePolicyHolders(holdings, { ...options, excludeTokens: new Set([`${POLICY}05`]) })

    expect(summary.excluded).toEqual({ scriptAddresses: 1, noStakeKey: 1, notShelley: 1, excludedTokens: 1 })
    expect(summary.holders).toEqual([{ stakeKey: 'stake1pointer', address: POINTER, nfts: 1, fungibleAmount: 0 }])
    expect(options.lookupAddress).toHaveBeenCalledTimes(1)
    expect(summary.tokenCount).toBe(4)
  })

  it('keeps stake keys whose amounts floor to 0 (they still fix the payout address)', async () => {
    const holdings = holdingsOf([match(base(6, 6), 1, 0, { [`${POLICY}.ff`]: 50 }), match(base(7, 7), 1, 1, { [`${POLICY}.ff`]: 500 })])
    const { holders } = await summarizePolicyHolders(holdings, { ...options, decimals: new Map([[`${POLICY}ff`, 2]]) })
    expect(holders.map((h) => h.fungibleAmount)).toEqual([0, 5])
  })
})

describe('getPolicyHoldings cache', () => {
  beforeEach(() => clearPolicyHoldingsCache())

  it('scans once while pages are read, at most 30 minutes, and never caches a failure', async () => {
    const scan = vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue(holdingsOf([]))
    const MIN = 60_000

    await expect(getPolicyHoldings(POLICY, scan, 0)).rejects.toThrow('busy')
    expect((await getPolicyHoldings(POLICY, scan, 1)).cached).toBe(false)
    for (const at of [9, 18, 27]) expect((await getPolicyHoldings(POLICY, scan, at * MIN)).cached).toBe(true)
    expect((await getPolicyHoldings(POLICY, scan, 30 * MIN + 1)).cached).toBe(false)
    expect(scan).toHaveBeenCalledTimes(3)
  })
})
