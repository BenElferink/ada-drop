import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextApiRequest, NextApiResponse } from 'next'

const kupo = vi.hoisted(() => ({ enabled: true }))
const getPolicyHoldings = vi.hoisted(() => vi.fn())
const populateToken = vi.hoisted(() => vi.fn())

vi.mock('@/utils/kupo', async (orig) => ({ ...(await orig<typeof import('@/utils/kupo')>()), isKupoEnabled: () => kupo.enabled }))
vi.mock('@/functions/backend/policyHolders', async (orig) => ({ ...(await orig<typeof import('./policyHolders')>()), getPolicyHoldings }))
vi.mock('@/functions/backend/populateToken', () => ({ default: populateToken }))
const assetsPolicyById = vi.hoisted(() => vi.fn())
vi.mock('@/utils/blockfrost', () => ({ default: { addresses: vi.fn(), assetsPolicyById } }))

import route from '@/pages/api/policy/[policy_id]/holders'
import { KupoError } from '@/utils/kupo'
import { POLICY_HOLDERS_PAGE_SIZE, POLICY_SCAN_UNAVAILABLE } from '@/constants'
import type { PolicyHoldings } from './policyHolders'

const POLICY = 'ab'.repeat(28)
// CIP-19 base address vector (key payment, key stake)
const BASE = 'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x'

const call = async (query: Record<string, string>) => {
  const headers: Record<string, string> = {}
  const out = { status: 0, body: undefined as any, headers }
  const res = {
    setHeader: (k: string, v: string) => (headers[k.toLowerCase()] = v),
    status: (s: number) => ((out.status = s), res),
    json: (b: unknown) => ((out.body = b), res),
    end: (b?: unknown) => ((out.body = b), res),
  }
  await route({ method: 'GET', query } as unknown as NextApiRequest, res as unknown as NextApiResponse)
  return out
}

const holdings = (tokens: { id: string; supply: bigint }[]): PolicyHoldings => ({
  tokens,
  addresses: new Map([[BASE, { slot: 1, outputIndex: 0, holdings: new Map(tokens.map((_, i) => [i, tokens[i].supply])) }]]),
  outputs: 1,
})

describe('policy holders route', () => {
  beforeEach(() => {
    kupo.enabled = true
    assetsPolicyById.mockReset()
    assetsPolicyById.mockResolvedValue(Array.from({ length: 20 }, (_, i) => ({ asset: `${POLICY}${i}`, quantity: '1' })))
    getPolicyHoldings.mockReset()
    populateToken.mockReset()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('answers 501 with the sentinel without a Kupo key, so the snapshot lists tokens instead', async () => {
    kupo.enabled = false
    const out = await call({ policy_id: POLICY })
    expect([out.status, out.body]).toEqual([501, POLICY_SCAN_UNAVAILABLE])
  })

  it('answers the same 501 for a policy with fewer than 20 tokens, which is cheaper token by token', async () => {
    const SMALL = 'ef'.repeat(28)
    assetsPolicyById.mockResolvedValue([{ asset: `${SMALL}01`, quantity: '3000' }])
    const out = await call({ policy_id: SMALL })
    expect([out.status, out.body]).toEqual([501, POLICY_SCAN_UNAVAILABLE])
    expect(assetsPolicyById).toHaveBeenCalledWith(SMALL, { count: 20, page: 1 })
    expect(getPolicyHoldings).not.toHaveBeenCalled()
  })

  it('validates the policy id and cursor', async () => {
    expect((await call({ policy_id: 'x' })).status).toBe(400)
    expect((await call({ policy_id: POLICY, after: '<b>' })).status).toBe(400)
  })

  it('returns per-stake-key totals with decimals from the token route, and passes exclusions of this policy only', async () => {
    getPolicyHoldings.mockResolvedValue({
      holdings: holdings([
        { id: `${POLICY}01`, supply: 1n },
        { id: `${POLICY}ff`, supply: 12345n },
        { id: `${POLICY}02`, supply: 1n },
      ]),
      cached: true,
    })
    populateToken.mockResolvedValue({ tokenAmount: { decimals: 2 } })

    const out = await call({ policy_id: POLICY.toUpperCase(), exclude_tokens: `${POLICY}02,${'cd'.repeat(28)}01` })

    expect(out.status).toBe(200)
    expect(out.headers['x-holders-source']).toBe('kupo-cache')
    expect(populateToken).toHaveBeenCalledWith(`${POLICY}ff`)
    expect(out.body).toMatchObject({ policyId: POLICY, tokenCount: 2, fungibleTokenCount: 1, holderCount: 1, excluded: { excludedTokens: 1 }, next: null })
    expect(out.body.holders).toEqual([{ stakeKey: expect.stringMatching(/^stake1/), address: BASE, nfts: 1, fungibleAmount: 123 }])
  })

  it(`pages by ${POLICY_HOLDERS_PAGE_SIZE} stake keys, after the given stake key`, async () => {
    getPolicyHoldings.mockResolvedValue({ holdings: holdings([{ id: `${POLICY}01`, supply: 1n }]), cached: false })
    const first = await call({ policy_id: POLICY })
    expect([first.body.holders.length, first.body.next]).toEqual([1, null])
    const past = await call({ policy_id: POLICY, after: first.body.holders[0].stakeKey })
    expect([past.status, past.body.holders, past.body.next]).toEqual([200, [], null])
  })

  it.each([
    [new KupoError('timed out', 504), 500, `Too many holders to list for policy ${POLICY}`],
    [new KupoError('too big', 413), 500, `Too many holders to list for policy ${POLICY}`],
    [new KupoError('bad pattern', 400), 404, `Policy not found: ${POLICY}`],
  ])('maps %s', async (error, status, body) => {
    getPolicyHoldings.mockRejectedValue(error)
    const out = await call({ policy_id: POLICY })
    expect([out.status, out.body]).toEqual([status, body])
  })

  it('answers 503 + Retry-After when Kupo stays busy', async () => {
    getPolicyHoldings.mockRejectedValue(new KupoError('busy', 429))
    const out = await call({ policy_id: POLICY })
    expect([out.status, out.headers['retry-after']]).toEqual([503, '30'])
  })

  it('sends policies with too many fungible tokens to resolve decimals for back to listing token by token', async () => {
    getPolicyHoldings.mockResolvedValue({ holdings: holdings(Array.from({ length: 26 }, (_, i) => ({ id: `${POLICY}${i.toString(16).padStart(2, '0')}`, supply: 5n }))), cached: false })
    const out = await call({ policy_id: POLICY })
    expect([out.status, out.body]).toEqual([501, POLICY_SCAN_UNAVAILABLE])
    expect(populateToken).not.toHaveBeenCalled()
  })
})
