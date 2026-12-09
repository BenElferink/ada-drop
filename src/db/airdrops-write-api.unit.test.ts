import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { eq } from 'drizzle-orm'
import type { AirdropDetailResponse, AirdropListResponse, AirdropRecipientsResponse } from '@/@types'
import type { ChainTx } from '@/functions/backend/chainTx'
import { baseAddressOf, lovelace, payoutTx, stakeKeyOf, token, TOKEN } from './testing/chainFixtures'
import { callRoute, createTestDb } from './testing/routeHarness'
import { airdropRecipients, airdrops, airdropTxs, tokens } from './schema'
import { resetRateLimits } from './writeApi'
import { WALLETS } from '@/constants'
import type { Db } from './types'

const chain = vi.hoisted(() => ({ txs: new Map<string, unknown>(), getTxOutputs: undefined as unknown as Mock<(hash: string) => Promise<unknown>> }))
chain.getTxOutputs = vi.fn(async (hash: string) => chain.txs.get(hash) ?? null)

let currentDb: Db | null = null
vi.mock('@/db/client', () => ({ getDb: () => currentDb }))
vi.mock('@/functions/backend/chainTx', () => ({ blockfrostChainTxSource: { getTxOutputs: (h: string) => chain.getTxOutputs(h) } }))
vi.mock('@/functions/sleep', () => ({ sleep: async () => undefined }))
const tokenRow = vi.hoisted(() => vi.fn())
vi.mock('@/functions/backend/airdropTokenRow', () => ({ airdropTokenRow: tokenRow }))

import listRoute from '@/pages/api/airdrops'
import detailRoute from '@/pages/api/airdrops/[airdrop_id]'
import recipientsRoute from '@/pages/api/airdrops/[airdrop_id]/recipients'
import txsRoute from '@/pages/api/airdrops/[airdrop_id]/txs'
import completeRoute from '@/pages/api/airdrops/[airdrop_id]/complete'

const CREATOR = 1
const OTHER = 2
const A = 11
const B = 12
const C = 13

const hash = (n: number) => n.toString(16).padStart(64, '0')

let db: Db
let close: () => Promise<void>

beforeAll(async () => {
  ;({ db, close } = await createTestDb())
})
afterAll(async () => close())

beforeEach(async () => {
  currentDb = db
  resetRateLimits()
  chain.txs.clear()
  chain.getTxOutputs.mockClear()
  tokenRow.mockReset()
  tokenRow.mockImplementation(async (tokenId: string) => ({ tokenId, name: tokenId === 'lovelace' ? 'ADA' : 'HOSKY', ticker: '', decimals: tokenId === 'lovelace' ? 6 : 0, thumb: '' }))
  await db.delete(airdrops)
  await db.delete(tokens)
})

const createAirdrop = async (tokenId = TOKEN, creator = CREATOR) => {
  const r = await callRoute<{ id: string }>(listRoute, { method: 'POST', body: { creatorStakeKey: stakeKeyOf(creator), tokenId, method: 'holders' } })
  expect(r.status).toBe(201)
  return r.body.id
}

const postTx = (id: string, txHash: string, recipients: { stakeKey: string; qty: string | number }[], ip?: string) =>
  callRoute<Record<string, unknown>>(txsRoute, { method: 'POST', query: { airdrop_id: id }, body: { txHash, recipients }, ip })

const claim = (...items: [number, string | number][]) => items.map(([stake, qty]) => ({ stakeKey: stakeKeyOf(stake), qty }))

const rowOf = async (id: string) => (await db.select().from(airdrops).where(eq(airdrops.id, id)))[0]
const storedTxs = async (id: string) => db.select().from(airdropTxs).where(eq(airdropTxs.airdropId, id))
const storedRecipients = async (id: string) => db.select().from(airdropRecipients).where(eq(airdropRecipients.airdropId, id))

describe('POST /api/airdrops', () => {
  it('creates a pending, unlisted airdrop and fills the token row from the chain', async () => {
    const id = await createAirdrop()
    expect(await rowOf(id)).toMatchObject({ status: 'pending', txCount: 0, totalQty: '0', creatorStakeKey: stakeKeyOf(CREATOR), method: 'holders' })
    expect(tokenRow).toHaveBeenCalledWith(TOKEN)
    expect((await callRoute(detailRoute, { query: { airdrop_id: id } })).status).toBe(404)
    expect((await callRoute<AirdropListResponse>(listRoute)).body.items).toEqual([])
  })

  it('reuses an existing token row', async () => {
    await createAirdrop()
    tokenRow.mockClear()
    await createAirdrop()
    expect(tokenRow).not.toHaveBeenCalled()
  })

  it('rejects bad input with 400', async () => {
    const post = (body: unknown) => callRoute(listRoute, { method: 'POST', body })
    expect((await post({ creatorStakeKey: 'stake1nope', tokenId: TOKEN })).status).toBe(400)
    expect((await post({ creatorStakeKey: baseAddressOf(CREATOR), tokenId: TOKEN })).status).toBe(400) // an address, not a stake key
    expect((await post({ creatorStakeKey: stakeKeyOf(CREATOR), tokenId: 'xyz' })).status).toBe(400)
    expect((await post({ creatorStakeKey: stakeKeyOf(CREATOR), tokenId: TOKEN, method: 'magic' })).status).toBe(400)
    expect((await post('not json')).status).toBe(400)
    expect(await db.select().from(airdrops)).toEqual([])
  })

  it('answers 400 for a token the chain does not know', async () => {
    tokenRow.mockRejectedValueOnce({ status_code: 404 })
    const r = await callRoute(listRoute, { method: 'POST', body: { creatorStakeKey: stakeKeyOf(CREATOR), tokenId: TOKEN } })
    expect(r).toMatchObject({ status: 400, body: { error: 'Unknown token' } })
  })

  it('rate limits creation per IP', async () => {
    for (let i = 0; i < 10; i++) await createAirdrop()
    const r = await callRoute(listRoute, { method: 'POST', body: { creatorStakeKey: stakeKeyOf(CREATOR), tokenId: TOKEN } })
    expect(r.status).toBe(429)
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0)
    const other = await callRoute(listRoute, { method: 'POST', body: { creatorStakeKey: stakeKeyOf(CREATOR), tokenId: TOKEN }, ip: '198.51.100.7' })
    expect(other.status).toBe(201)
  })

  it('still serves GET and refuses other methods', async () => {
    expect((await callRoute(listRoute)).status).toBe(200)
    const r = await callRoute(listRoute, { method: 'DELETE' })
    expect(r.status).toBe(405)
    expect(r.headers.allow).toBe('GET, POST')
  })
})

describe('POST /api/airdrops/:id/txs', () => {
  it('records a tx whose outputs match the claim and lists the airdrop', async () => {
    const id = await createAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), CREATOR, TOKEN, [{ stake: A, qty: '100' }, { stake: B, qty: '250' }]))

    const r = await postTx(id, hash(1), claim([A, '100'], [B, 250]))
    expect(r).toMatchObject({ status: 201, body: { status: 'recorded', duplicate: false, recipientCount: 2, totalQty: '350' } })

    expect(await rowOf(id)).toMatchObject({ status: 'active', txCount: 1, recipientCount: 2, totalQty: '350' })
    const detail = await callRoute<AirdropDetailResponse>(detailRoute, { query: { airdrop_id: id } })
    expect(detail.body.txs).toMatchObject([{ txHash: hash(1), recipientCount: 2, totalQty: '350' }])
    const recipients = await callRoute<AirdropRecipientsResponse>(recipientsRoute, { query: { airdrop_id: id } })
    expect(recipients.body.items.map((i) => [i.stakeKey, i.qty]).sort()).toEqual([[stakeKeyOf(A), '100'], [stakeKeyOf(B), '250']].sort())
  })

  it('accumulates totals over several txs and keeps quantities beyond 2^53 exact', async () => {
    const id = await createAirdrop()
    const big = '123456789012345678901234567890'
    chain.txs.set(hash(1), payoutTx(hash(1), CREATOR, TOKEN, [{ stake: A, qty: big }]))
    chain.txs.set(hash(2), payoutTx(hash(2), CREATOR, TOKEN, [{ stake: B, qty: '10' }, { stake: C, qty: '5' }]))
    expect((await postTx(id, hash(1), claim([A, big]))).status).toBe(201)
    expect((await postTx(id, hash(2), claim([B, '10'], [C, '5']))).status).toBe(201)
    expect(await rowOf(id)).toMatchObject({ txCount: 2, recipientCount: 3, totalQty: '123456789012345678901234567905' })
  })

  it('stores the same tx once when posted twice, even concurrently', async () => {
    const id = await createAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), CREATOR, TOKEN, [{ stake: A, qty: '100' }]))

    const [first, second] = await Promise.all([postTx(id, hash(1), claim([A, '100'])), postTx(id, hash(1), claim([A, '100']))])
    expect([first.status, second.status].sort()).toEqual([200, 201])
    const again = await postTx(id, hash(1).toUpperCase(), claim([A, '100']))
    expect(again).toMatchObject({ status: 200, body: { status: 'recorded', duplicate: true } })

    expect(await storedTxs(id)).toHaveLength(1)
    expect(await storedRecipients(id)).toHaveLength(1)
    expect(await rowOf(id)).toMatchObject({ txCount: 1, recipientCount: 1, totalQty: '100' })
  })

  it('answers 202 with a retry hint while the chain has not indexed the tx, storing nothing', async () => {
    const id = await createAirdrop()
    const r = await postTx(id, hash(9), claim([A, '100']))
    expect(r).toMatchObject({ status: 202, body: { status: 'pending', retryAfter: 10 } })
    expect(r.headers['retry-after']).toBe('10')
    expect(chain.getTxOutputs).toHaveBeenCalledTimes(3) // brief polling inside the request
    expect(await storedTxs(id)).toEqual([])
    expect(await rowOf(id)).toMatchObject({ status: 'pending', txCount: 0 })
  })

  describe('rejects with 422 and stores nothing when the tx does not match the claim', () => {
    const cases: [string, ChainTx, ReturnType<typeof claim>][] = [
      ['wrong quantity', payoutTx(hash(1), CREATOR, TOKEN, [{ stake: A, qty: '99' }]), claim([A, '100'])],
      ['wrong token', payoutTx(hash(1), CREATOR, 'f'.repeat(56) + '01', [{ stake: A, qty: '100' }]), claim([A, '100'])],
      ['ADA instead of the token', payoutTx(hash(1), CREATOR, 'lovelace', [{ stake: A, qty: '100' }]), claim([A, '100'])],
      ['wrong sender', payoutTx(hash(1), OTHER, TOKEN, [{ stake: A, qty: '100' }]), claim([A, '100'])],
      ['a recipient the tx does not pay', payoutTx(hash(1), CREATOR, TOKEN, [{ stake: A, qty: '100' }]), claim([A, '100'], [B, '100'])],
      ['a claim leaving out a recipient', payoutTx(hash(1), CREATOR, TOKEN, [{ stake: A, qty: '100' }, { stake: B, qty: '100' }]), claim([A, '100'])],
      ['the creator claimed as a recipient', payoutTx(hash(1), CREATOR, TOKEN, [{ stake: A, qty: '100' }]), claim([A, '100'], [CREATOR, '999999999000'])],
      ['a tx whose scripts failed (no inputs or outputs created)', { txHash: hash(1), inputs: [], outputs: [] }, claim([A, '100'])],
    ]

    for (const [name, tx, claimed] of cases) {
      it(name, async () => {
        const id = await createAirdrop()
        chain.txs.set(hash(1), tx)
        const r = await postTx(id, hash(1), claimed)
        expect(r.status).toBe(422)
        expect(await storedTxs(id)).toEqual([])
        expect(await storedRecipients(id)).toEqual([])
        expect(await rowOf(id)).toMatchObject({ status: 'pending', txCount: 0, totalQty: '0' })
      })
    }
  })

  it('answers 409 when a recorded tx is posted again with other recipients, keeping the stored ones', async () => {
    const id = await createAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), CREATOR, TOKEN, [{ stake: A, qty: '100' }, { stake: B, qty: '50' }]))
    expect((await postTx(id, hash(1), claim([A, '100'], [B, '50']))).status).toBe(201)
    expect((await postTx(id, hash(1), claim([A, '100'])))).toMatchObject({ status: 409, body: { error: 'Transaction is already recorded with other recipients' } })
    expect((await postTx(id, hash(1), claim([A, '100'], [B, '51']))).status).toBe(409)
    expect((await postTx(id, hash(1), claim([B, '50'], [A, '100']))).status).toBe(200) // order doesn't matter
    expect(await storedRecipients(id)).toHaveLength(2)
  })

  it('lets the ADA service fee output go unclaimed', async () => {
    const id = await createAirdrop('lovelace')
    const tx = payoutTx(hash(1), CREATOR, 'lovelace', [{ stake: A, qty: 1_500_000 }])
    tx.outputs.push({ address: WALLETS['ADDRESSES']['DEV'], amount: [lovelace(2_000_000)] })
    chain.txs.set(hash(1), tx)
    expect((await postTx(id, hash(1), claim([A, 1_500_000]))).status).toBe(201)
  })

  it('stores stake keys in lower case', async () => {
    const r = await callRoute<{ id: string }>(listRoute, { method: 'POST', body: { creatorStakeKey: stakeKeyOf(CREATOR).toUpperCase(), tokenId: TOKEN } })
    expect(r.status).toBe(201)
    expect((await rowOf(r.body.id)).creatorStakeKey).toBe(stakeKeyOf(CREATOR))
    chain.txs.set(hash(1), payoutTx(hash(1), CREATOR, TOKEN, [{ stake: A, qty: '100' }]))
    expect((await postTx(r.body.id, hash(1), [{ stakeKey: stakeKeyOf(A).toUpperCase(), qty: '100' }])).status).toBe(201)
    expect((await storedRecipients(r.body.id))[0].stakeKey).toBe(stakeKeyOf(A))
  })

  it('answers 409 for a tx already recorded under another airdrop', async () => {
    const first = await createAirdrop()
    const second = await createAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), CREATOR, TOKEN, [{ stake: A, qty: '100' }]))
    expect((await postTx(first, hash(1), claim([A, '100']))).status).toBe(201)
    expect((await postTx(second, hash(1), claim([A, '100']))).status).toBe(409)
    expect(await storedTxs(second)).toEqual([])
  })

  it('answers 503 with Retry-After when the chain API is rate limited', async () => {
    const id = await createAirdrop()
    chain.getTxOutputs.mockRejectedValueOnce({ status_code: 429 })
    const r = await postTx(id, hash(1), claim([A, '100']))
    expect(r.status).toBe(503)
    expect(r.headers['retry-after']).toBe('30')
  })

  it('validates the body', async () => {
    const id = await createAirdrop()
    const tooMany = Array.from({ length: 251 }, (_, i) => ({ stakeKey: stakeKeyOf(i), qty: '1' }))
    expect((await postTx(id, 'abc', claim([A, '1']))).status).toBe(400)
    expect((await postTx(id, hash(1), [])).status).toBe(400)
    expect((await postTx(id, hash(1), tooMany)).status).toBe(400)
    expect((await postTx(id, hash(1), claim([A, '1'], [A, '2']))).status).toBe(400)
    expect((await postTx(id, hash(1), claim([A, '0']))).status).toBe(400)
    expect((await postTx(id, hash(1), claim([A, '1.5']))).status).toBe(400)
    expect((await postTx(id, hash(1), claim([A, -1]))).status).toBe(400)
    expect(chain.getTxOutputs).not.toHaveBeenCalled()
  })

  it('answers 409 for a legacy airdrop without looking up the chain, storing nothing', async () => {
    await db.insert(tokens).values({ tokenId: 'lovelace', name: 'ADA', decimals: 6 })
    await db.insert(airdrops).values({ id: 'legacy-1', creatorStakeKey: stakeKeyOf(CREATOR), tokenId: 'lovelace', totalQty: '5', status: 'completed', legacy: true })
    chain.txs.set(hash(1), payoutTx(hash(1), CREATOR, 'lovelace', [{ stake: A, qty: '100' }]))
    expect((await postTx('legacy-1', hash(1), claim([A, '100']))).status).toBe(409)
    expect(chain.getTxOutputs).not.toHaveBeenCalled()
    expect(await storedTxs('legacy-1')).toEqual([])
    expect(await callRoute(completeRoute, { method: 'POST', query: { airdrop_id: 'legacy-1' } })).toMatchObject({ status: 409, body: { error: 'Legacy airdrops are already completed' } })
    expect(await rowOf('legacy-1')).toMatchObject({ legacy: true, txCount: 0, totalQty: '5', status: 'completed' })
  })

  it('answers 404 for an unknown airdrop and 405 for GET', async () => {
    expect((await postTx('nope', hash(1), claim([A, '1']))).status).toBe(404)
    expect((await callRoute(txsRoute, { query: { airdrop_id: 'x' } })).status).toBe(405)
  })

  it('answers 503 without a database', async () => {
    currentDb = null
    expect(await postTx('x', hash(1), claim([A, '1']))).toMatchObject({
      status: 503,
      body: { error: 'Database not configured', code: 'db_unavailable' },
    })
  })
})

describe('POST /api/airdrops/:id/complete', () => {
  it('completes only after a verified tx, and later txs are still recorded', async () => {
    const id = await createAirdrop('lovelace')
    const complete = () => callRoute(completeRoute, { method: 'POST', query: { airdrop_id: id }, body: {} })

    expect((await complete()).status).toBe(409)

    chain.txs.set(hash(1), payoutTx(hash(1), CREATOR, 'lovelace', [{ stake: A, qty: 1_500_000 }]))
    expect((await postTx(id, hash(1), claim([A, 1_500_000]))).status).toBe(201)
    expect(await complete()).toMatchObject({ status: 200, body: { id, status: 'completed' } })

    chain.txs.set(hash(2), {
      txHash: hash(2),
      inputs: [{ address: baseAddressOf(CREATOR), amount: [lovelace(10_000_000)] }],
      outputs: [{ address: baseAddressOf(B), amount: [lovelace(2_000_000), token('5')] }],
    })
    expect((await postTx(id, hash(2), claim([B, '2000000']))).status).toBe(201)
    expect(await rowOf(id)).toMatchObject({ status: 'completed', txCount: 2, totalQty: '3500000' })
  })

  it('answers 404 for an unknown airdrop', async () => {
    expect((await callRoute(completeRoute, { method: 'POST', query: { airdrop_id: 'nope' }, body: {} })).status).toBe(404)
  })
})
