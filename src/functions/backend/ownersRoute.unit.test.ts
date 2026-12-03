import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextApiRequest, NextApiResponse } from 'next'

const kupo = vi.hoisted(() => ({ enabled: true }))
const getAssetHolders = vi.hoisted(() => vi.fn())
const assetsAddresses = vi.hoisted(() => vi.fn())

vi.mock('@/utils/kupo', async (orig) => ({ ...(await orig<typeof import('@/utils/kupo')>()), isKupoEnabled: () => kupo.enabled }))
vi.mock('@/functions/backend/assetHolders', async (orig) => ({ ...(await orig<typeof import('./assetHolders')>()), getAssetHolders }))
vi.mock('@/utils/blockfrost', () => ({ default: { assetsAddresses, addresses: vi.fn() } }))

import ownersRoute from '@/pages/api/token/[token_id]/owners'
import { KupoError } from '@/utils/kupo'

const TOKEN = 'c0e65618da9d3d39d20d0f7cdefc6481aebe616fe063a447d8647c9056454741'
// CIP-19 test vectors: base address with a key stake credential, and an enterprise script address
const BASE = 'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x'
const STAKE = 'stake1uyehkck0lajq8gr28t9uxnuvgcqrc6070x3k9r8048z8y5gh6ffgw'
const SCRIPT = 'addr1w8phkx6acpnf78fuvxn0mkew3l0fd058hzquvz7w36x4gtcyjy7wx'

const call = async (query: Record<string, string>) => {
  const headers: Record<string, string> = {}
  const out = { status: 0, body: undefined as any, headers }
  const res = {
    setHeader: (k: string, v: string) => (headers[k.toLowerCase()] = v),
    status: (s: number) => ((out.status = s), res),
    json: (b: unknown) => ((out.body = b), res),
    end: (b?: unknown) => ((out.body = b), res),
  }
  await ownersRoute({ method: 'GET', query } as unknown as NextApiRequest, res as unknown as NextApiResponse)
  return out
}

describe('token owners route', () => {
  beforeEach(() => {
    kupo.enabled = true
    getAssetHolders.mockReset()
    assetsAddresses.mockReset()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('serves 100-holder pages from one Kupo scan, in its order', async () => {
    const holders = Array.from({ length: 250 }, (_, i) => ({ address: i % 2 ? BASE : SCRIPT, quantity: String(i + 1) }))
    getAssetHolders.mockResolvedValue({ holders, cached: true })

    const page3 = await call({ token_id: TOKEN, page: '3' })

    expect(page3.status).toBe(200)
    expect(page3.headers['x-holders-source']).toBe('kupo-cache')
    expect(page3.body.owners).toHaveLength(50)
    expect(page3.body.owners[0]).toEqual({ quantity: 201, stakeKey: '', addresses: [{ address: SCRIPT, isScript: true }] })
    expect(page3.body.owners[1]).toEqual({ quantity: 202, stakeKey: STAKE, addresses: [{ address: BASE, isScript: false }] })
    expect((await call({ token_id: TOKEN, page: '4' })).body.owners).toEqual([])
    expect(assetsAddresses).not.toHaveBeenCalled()
  })

  it('uses the Blockfrost API when no Kupo key is set', async () => {
    kupo.enabled = false
    assetsAddresses.mockResolvedValue([{ address: BASE, quantity: '7' }])

    const page = await call({ token_id: TOKEN, page: '2' })

    expect(page.headers['x-holders-source']).toBe('blockfrost')
    expect(assetsAddresses).toHaveBeenCalledWith(TOKEN, { count: 100, page: 2, order: 'asc' })
    expect(page.body.owners).toEqual([{ quantity: 7, stakeKey: STAKE, addresses: [{ address: BASE, isScript: false }] }])
    expect(getAssetHolders).not.toHaveBeenCalled()
  })

  it('uses the Blockfrost API for tokens Kupo cannot match (empty asset name)', async () => {
    assetsAddresses.mockResolvedValue([])
    await call({ token_id: TOKEN.slice(0, 56), page: '1' })
    expect(assetsAddresses).toHaveBeenCalled()
    expect(getAssetHolders).not.toHaveBeenCalled()
  })

  it('answers 503 + Retry-After when Kupo stays busy', async () => {
    getAssetHolders.mockRejectedValue(new KupoError('Kupo answered 503', 429))
    const out = await call({ token_id: TOKEN, page: '1' })
    expect(out.status).toBe(503)
    expect(out.headers['retry-after']).toBe('30')
  })

  it('explains when a token has too many holders to scan', async () => {
    getAssetHolders.mockRejectedValue(new KupoError('Kupo request failed: timed out', 504))
    const out = await call({ token_id: TOKEN, page: '1' })
    expect(out.status).toBe(500)
    expect(out.body).toBe(`Too many holders to list for token ${TOKEN}`)
  })

  it('rejects a page that is not a positive integer', async () => {
    expect((await call({ token_id: TOKEN, page: '0' })).status).toBe(400)
    expect((await call({ token_id: TOKEN, page: 'x' })).status).toBe(400)
  })
})
