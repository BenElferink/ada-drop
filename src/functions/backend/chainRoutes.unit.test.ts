import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextApiRequest, NextApiResponse } from 'next'

// Every chain call fails the way blockfrost-js reports a 429 that outlived its retries
const rateLimited = { status_code: 429, error: 'Too Many Requests', message: '429: Too Many Requests' }
const chain = vi.hoisted(() => new Proxy({}, { get: () => () => Promise.reject(rateLimited) }))
vi.mock('@/utils/blockfrost', () => ({ default: chain }))
vi.mock('@/utils/firebase', () => ({
  firestore: { collection: () => ({ where: () => ({ get: async () => ({ empty: true, docs: [] }) }) }) },
}))

import poolRoute from '@/pages/api/pool/[pool_id]/index'
import delegatorsRoute from '@/pages/api/pool/[pool_id]/delegators'
import tokenRoute from '@/pages/api/token/[token_id]/index'
import ownersRoute from '@/pages/api/token/[token_id]/owners'
import policyRoute from '@/pages/api/policy/[policy_id]/index'
import txRoute from '@/pages/api/transaction/[transaction_id]/index'
import walletRoute from '@/pages/api/wallet/[wallet_id]/index'
import epochRoute from '@/pages/api/epoch/index'

const POOL = 'pool1z5uqdk7dzdxaae5633fqfcu2eqzy3a3rgtuvy087fdld7yws0xt'
const TOKEN = '29d222ce763455e3d7a09a665ce554f00ac89d2e99a1a83d267170c64d494e'
const STAKE = 'stake1uyehkck0lajq8gr28t9uxnuvgcqrc6070x3k9r8048z8y5gh6ffgw'

const call = async (handler: (req: NextApiRequest, res: NextApiResponse) => unknown, query: Record<string, string>) => {
  const headers: Record<string, string> = {}
  const out = { status: 0, body: undefined as unknown, headers }
  const res = {
    setHeader: (k: string, v: string) => (headers[k.toLowerCase()] = v),
    status: (s: number) => ((out.status = s), res),
    json: (b: unknown) => ((out.body = b), res),
    end: (b?: unknown) => ((out.body = b), res),
  }
  await handler({ method: 'GET', query } as unknown as NextApiRequest, res as unknown as NextApiResponse)
  return out
}

describe('API routes when the chain API stays rate limited', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it.each([
    ['pool', poolRoute, { pool_id: POOL }],
    ['delegators', delegatorsRoute, { pool_id: POOL, page: '1' }],
    ['token', tokenRoute, { token_id: TOKEN }],
    ['owners', ownersRoute, { token_id: TOKEN, page: '1' }],
    ['policy', policyRoute, { policy_id: TOKEN.slice(0, 56) }],
    ['transaction', txRoute, { transaction_id: '00'.repeat(32) }],
    ['wallet', walletRoute, { wallet_id: STAKE }],
    ['epoch', epochRoute, {}],
  ])('%s answers 503 with Retry-After so the browser waits instead of aborting', async (_name, handler, query) => {
    const out = await call(handler as never, query)

    expect(out.status).toBe(503)
    expect(out.headers['retry-after']).toBe('30')
    expect(out.body).toBe('Chain API rate limit reached, retry shortly')
  })
})
