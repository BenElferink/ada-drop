import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { bech32 } from 'bech32'
import type { NextApiRequest, NextApiResponse } from 'next'
import { callRoute, createTestDb } from './testing/routeHarness'
import { writeRateLimits } from './schema'
import type { Db } from './types'

// GET routes check their ids before any chain-API call, and the heavy ones are limited per IP (#181).

// Every chain-API call is recorded, then answered "not found": what the route answers after it doesn't matter here.
const chain = vi.hoisted(() => {
  const calls: string[] = []
  const notFound = { status_code: 404, error: 'Not Found', message: 'The requested component has not been found.' }
  const node = (path: string[]): unknown =>
    new Proxy(function () {}, {
      get: (_t, key) => (key === 'then' || typeof key === 'symbol' ? undefined : node([...path, key])),
      apply: () => {
        calls.push(path.join('.'))
        return Promise.reject(notFound)
      },
    })
  return { calls, api: node([]) }
})
vi.mock('@/utils/blockfrost', () => ({ default: chain.api }))
vi.mock('@/utils/ada-handle', () => ({ default: { resolveHolderFromHandle: () => (chain.calls.push('handle'), Promise.reject(new Error('no holder'))) } }))
vi.mock('@/utils/kupo', async (orig) => ({ ...(await orig<typeof import('@/utils/kupo')>()), isKupoEnabled: () => false }))

let currentDb: Db | null = null
vi.mock('@/db/client', () => ({ getDb: () => currentDb }))

import txRoute from '@/pages/api/transaction/[transaction_id]/index'
import tokenRoute from '@/pages/api/token/[token_id]/index'
import ownersRoute from '@/pages/api/token/[token_id]/owners'
import policyRoute from '@/pages/api/policy/[policy_id]/index'
import holdersRoute from '@/pages/api/policy/[policy_id]/holders'
import poolRoute from '@/pages/api/pool/[pool_id]/index'
import poolDelegatorsRoute from '@/pages/api/pool/[pool_id]/delegators'
import drepRoute from '@/pages/api/drep/[drep_id]/index'
import drepDelegatorsRoute from '@/pages/api/drep/[drep_id]/delegators'
import walletRoute from '@/pages/api/wallet/[wallet_id]/index'
import { CHAIN_READS_PER_MINUTE, READ_LIMIT_UNAVAILABLE_RETRY_SECONDS, type ChainReadRoute } from './readLimit'
import { resetRateLimits } from './writeApi'

type Handler = (req: NextApiRequest, res: NextApiResponse) => unknown

const TX = '3d541f711f08cee682a1550a5fa2b518e027fef29b3e064a158d36dc4706b738'
const POLICY = '29d222ce763455e3d7a09a665ce554f00ac89d2e99a1a83d267170c6'
const TOKEN = `${POLICY}4d494e`
const POOL = 'pool1z5uqdk7dzdxaae5633fqfcu2eqzy3a3rgtuvy087fdld7yws0xt'
const STAKE = 'stake1uyehkck0lajq8gr28t9uxnuvgcqrc6070x3k9r8048z8y5gh6ffgw'
const DREP = 'drep1y24tjwhn6e436jcsz839r48qslrmtyz6ahxthhr99h7jglq56vmey'

/** Ids that must never reach a chain-API path: other paths, query strings, wrong lengths and wrong kinds. */
const ESCAPES = ['../epochs/latest', 'x?count=100', 'a/b', '..', '']

const routes: { name: string; handler: Handler; param: string; good: string; bad: string[]; extra?: Record<string, string> }[] = [
  { name: 'transaction', handler: txRoute, param: 'transaction_id', good: TX, bad: [TX.slice(1), `${TX}00`, TX.replace(/^./, 'g'), POLICY] },
  { name: 'token', handler: tokenRoute, param: 'token_id', good: TOKEN, bad: [TOKEN.slice(1), `${TOKEN}0`, `${POLICY}${'00'.repeat(33)}`, 'LOVELACE'] },
  { name: 'token owners', handler: ownersRoute, param: 'token_id', good: TOKEN, bad: [TOKEN.slice(1), `${TOKEN}0`, 'lovelace'] },
  { name: 'policy', handler: policyRoute, param: 'policy_id', good: POLICY, bad: [POLICY.slice(1), TOKEN, POLICY.replace(/^./, 'g')] },
  { name: 'policy holders', handler: holdersRoute, param: 'policy_id', good: POLICY, bad: [POLICY.slice(1), TOKEN] },
  { name: 'pool', handler: poolRoute, param: 'pool_id', good: POOL, bad: [POOL.slice(0, -1), POOL.toUpperCase(), 'pool1/../../accounts', STAKE] },
  { name: 'pool delegators', handler: poolDelegatorsRoute, param: 'pool_id', good: POOL, bad: [POOL.slice(0, -1), 'pool1/../../accounts', STAKE] },
  { name: 'drep', handler: drepRoute, param: 'drep_id', good: DREP, bad: [DREP.slice(0, -1), 'drep1/../x'] },
  { name: 'drep delegators', handler: drepDelegatorsRoute, param: 'drep_id', good: DREP, bad: [DREP.slice(0, -1), 'drep1/../x'] },
  {
    name: 'wallet',
    handler: walletRoute,
    param: 'wallet_id',
    good: STAKE,
    bad: [STAKE.slice(0, -1), 'stake1/../../pools', 'addr1/../x', '$handle/../x', '$', '$.', '$..', '$a@..', 'abcd', POOL],
  },
]

let db: Db
let close: () => Promise<void>
let ipCounter = 0
const nextIp = () => `198.51.100.${++ipCounter % 250}`

beforeAll(async () => {
  ;({ db, close } = await createTestDb())
})
afterAll(async () => close())
beforeEach(async () => {
  chain.calls.length = 0
  currentDb = db
  resetRateLimits()
  await db.delete(writeRateLimits)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET routes refuse malformed ids before any chain-API call (#181)', () => {
  for (const r of routes) {
    it.each([...ESCAPES, ...r.bad])(`${r.name} answers 400 for %j`, async (id) => {
      const out = await callRoute(r.handler, { query: { [r.param]: id, ...r.extra }, ip: nextIp() })

      expect(out.status).toBe(400)
      expect(chain.calls).toEqual([])
    })

    it(`${r.name} asks the chain API about a well-formed id`, async () => {
      const out = await callRoute(r.handler, { query: { [r.param]: r.good, ...r.extra }, ip: nextIp() })

      expect(out.status).not.toBe(429)
      // without a Kupo key the holders route answers 501 before any call (the snapshot then lists tokens)
      if (r.name === 'policy holders') expect(out.status).toBe(501)
      else expect(chain.calls.length).toBeGreaterThan(0)
    })
  }

  it('the wallet route still takes an address, an ADA Handle and address bytes in hex', async () => {
    const hex = '01' + '00'.repeat(56)
    const address = bech32.encode('addr', bech32.toWords(Buffer.from(hex, 'hex')), 1000)
    for (const id of [address, '$ada_drop', '$sub@ada_drop', hex]) {
      chain.calls.length = 0
      const out = await callRoute(walletRoute, { query: { wallet_id: id }, ip: nextIp() })
      expect(out.status, id).not.toBe(429)
      expect(chain.calls.length, id).toBeGreaterThan(0)
    }
  })
})

const limited: { route: ChainReadRoute; handler: Handler; query: Record<string, string> }[] = [
  { route: 'wallet', handler: walletRoute, query: { wallet_id: STAKE } },
  { route: 'policy', handler: policyRoute, query: { policy_id: POLICY } },
  { route: 'policy-holders', handler: holdersRoute, query: { policy_id: POLICY } },
  { route: 'token-owners', handler: ownersRoute, query: { token_id: TOKEN } },
  { route: 'pool-delegators', handler: poolDelegatorsRoute, query: { pool_id: POOL } },
  { route: 'drep-delegators', handler: drepDelegatorsRoute, query: { drep_id: DREP } },
]

describe('heavy GET routes are limited per IP (#181)', () => {
  it.each(limited)('$route: past its limit an IP gets 429 + Retry-After, without a chain call; another IP is still served', async ({ route, handler, query }) => {
    const ip = '203.0.113.7'
    const limit = CHAIN_READS_PER_MINUTE[route]
    for (let i = 0; i < limit; i++) expect((await callRoute(handler, { query, ip })).status).not.toBe(429)

    chain.calls.length = 0
    const over = await callRoute(handler, { query, ip })
    expect(over.status).toBe(429)
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0)
    expect(over.headers['cache-control']).toBe('no-store')
    expect(chain.calls).toEqual([])

    // the same /64 is one client; another address is not
    const other = await callRoute(handler, { query, ip: '203.0.113.8' })
    expect(other.status).not.toBe(429)
  })

  it('counts IPv6 clients by their /64', async () => {
    const limit = CHAIN_READS_PER_MINUTE.wallet
    for (let i = 0; i < limit; i++) await callRoute(walletRoute, { query: { wallet_id: STAKE }, ip: `2001:db8:1:2::${(i + 1).toString(16)}` })

    expect((await callRoute(walletRoute, { query: { wallet_id: STAKE }, ip: '2001:db8:1:2:ffff::1' })).status).toBe(429)
    expect((await callRoute(walletRoute, { query: { wallet_id: STAKE }, ip: '2001:db8:1:3::1' })).status).not.toBe(429)
  })

  it('keeps the count in the database, so every server instance shares it', async () => {
    await callRoute(walletRoute, { query: { wallet_id: STAKE }, ip: '203.0.113.9' })

    const rows = await db.select().from(writeRateLimits)
    expect(rows.map((r) => [r.bucket, r.count])).toEqual([['chain-reads:wallet:ip:203.0.113.9', 1]])
  })

  it('a malformed id is refused before it is counted', async () => {
    await callRoute(walletRoute, { query: { wallet_id: 'a/b' }, ip: '203.0.113.10' })

    expect(await db.select().from(writeRateLimits)).toEqual([])
  })

  it('fails closed: when the limit store fails, 503 + Retry-After and no chain call', async () => {
    currentDb = { execute: () => Promise.reject(new Error('connection refused')) } as unknown as Db

    const out = await callRoute(walletRoute, { query: { wallet_id: STAKE }, ip: nextIp() })

    expect(out.status).toBe(503)
    expect(out.headers['retry-after']).toBe(String(READ_LIMIT_UNAVAILABLE_RETRY_SECONDS))
    expect(chain.calls).toEqual([])
  })

  it('without a database (local development) the limit is kept in memory', async () => {
    currentDb = null
    const ip = '203.0.113.11'
    for (let i = 0; i < CHAIN_READS_PER_MINUTE.policy; i++) await callRoute(policyRoute, { query: { policy_id: POLICY }, ip })

    expect((await callRoute(policyRoute, { query: { policy_id: POLICY }, ip })).status).toBe(429)
  })

  it('light lookups the payout depends on (transaction, token, pool) are not limited', async () => {
    const ip = '203.0.113.12'
    for (let i = 0; i < 200; i++) {
      for (const [handler, query] of [
        [txRoute, { transaction_id: TX }],
        [tokenRoute, { token_id: TOKEN }],
        [poolRoute, { pool_id: POOL }],
      ] as const)
        expect((await callRoute(handler as Handler, { query, ip })).status).not.toBe(429)
    }
  })
})
