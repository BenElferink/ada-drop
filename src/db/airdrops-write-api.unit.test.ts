import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import type { AirdropDetailResponse, AirdropListResponse, AirdropRecipientsResponse } from '@/@types'
import type { ChainTx } from '@/functions/backend/chainTx'
import { decodeAirdropWriteToken, encodeAirdropWriteToken, newAirdropId, WRITE_TOKEN_TTL_MS } from '@/functions/airdropWriteProof'
import { baseAddressOf, lovelace, payoutTx, stakeKeyOf, token, TOKEN } from './testing/chainFixtures'
import { callRoute, createTestDb } from './testing/routeHarness'
import { baseAddressOfSigner, TEST_SITE, testSigner, writeTokenFor } from './testing/writeTokenWallet'
import { verifyWriteToken, WriteAuthError } from './writeAuth'
import { airdropRecipients, airdrops, airdropTxs, tokens, writeRateLimits } from './schema'
import { dbRateLimitWait } from './queries/airdropWrites'
import { CHAIN_WRITES_PER_MINUTE, ipBucket } from './handlers/airdropWrites'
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

// The creator's wallet: a real key, so its write tokens carry real CIP-30 signatures (#135).
const CREATOR = testSigner(1)
const OTHER = testSigner(2)
const FROM = baseAddressOfSigner(CREATOR)
const A = 11
const B = 12
const C = 13

const hash = (n: number) => n.toString(16).padStart(64, '0')
const bearer = (token: string) => ({ authorization: `Bearer ${token}` })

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
  await db.delete(writeRateLimits)
})

/** A new airdrop's id and write token (nothing is stored until its first tx). */
const newAirdrop = async (tokenId = TOKEN, signer = CREATOR, method: 'holders' | null = 'holders') => {
  const { token: writeToken, airdropId } = await writeTokenFor(signer, { tokenId, method })
  return { id: airdropId, writeToken, tokenId, method }
}

type Target = { id: string; writeToken?: string; tokenId?: string; method?: string | null }

const checkToken = (writeToken?: string, ip?: string) =>
  callRoute<Record<string, unknown>>(listRoute, { method: 'POST', body: {}, headers: writeToken ? bearer(writeToken) : {}, ip })

const postTx = (a: Target, txHash: string, recipients: { stakeKey: string; qty: string | number }[], ip?: string) =>
  callRoute<Record<string, unknown>>(txsRoute, {
    method: 'POST',
    query: { airdrop_id: a.id },
    body: { tokenId: a.tokenId ?? TOKEN, method: a.method === undefined ? 'holders' : a.method, txHash, recipients },
    headers: a.writeToken ? bearer(a.writeToken) : {},
    ip,
  })

const complete = (a: Target) =>
  callRoute<Record<string, unknown>>(completeRoute, { method: 'POST', query: { airdrop_id: a.id }, body: {}, headers: a.writeToken ? bearer(a.writeToken) : {} })

const claim = (...items: [number, string | number][]) => items.map(([stake, qty]) => ({ stakeKey: stakeKeyOf(stake), qty }))

const rowOf = async (id: string) => (await db.select().from(airdrops).where(eq(airdrops.id, id)))[0]
const storedTxs = async (id: string) => db.select().from(airdropTxs).where(eq(airdropTxs.airdropId, id))
const storedRecipients = async (id: string) => db.select().from(airdropRecipients).where(eq(airdropRecipients.airdropId, id))
const rowCounts = async () => ({
  airdrops: (await db.select().from(airdrops)).length,
  txs: (await db.select().from(airdropTxs)).length,
  recipients: (await db.select().from(airdropRecipients)).length,
  tokens: (await db.select().from(tokens)).length,
})
const NO_ROWS = { airdrops: 0, txs: 0, recipients: 0, tokens: 0 }

/** The token with one claim field changed, keeping the original signature. */
const tampered = (writeToken: string, change: Record<string, string | null>) => {
  const decoded = decodeAirdropWriteToken(writeToken)!
  return encodeAirdropWriteToken({ ...decoded, claim: { ...decoded.claim, ...change } })
}

describe('write token lifetime (#135)', () => {
  it('lasts 24 hours: accepted at 23h59m, refused at 24h', async () => {
    const issued = Date.parse('2026-12-10T10:00:00.000Z')
    const { token: t } = await writeTokenFor(testSigner(1), { now: issued })
    expect(WRITE_TOKEN_TTL_MS).toBe(24 * 3600_000)
    expect(verifyWriteToken(t, { site: TEST_SITE, now: issued + 23 * 3600_000 + 59 * 60_000 }).creatorStakeKey).toBe(testSigner(1).stakeKey)
    expect(() => verifyWriteToken(t, { site: TEST_SITE, now: issued + 24 * 3600_000 })).toThrow(/expired/)
  })
})

describe('write token signature encodings (#177)', () => {
  const withSignature = (writeToken: string, change: (d: { signature: string; key: string }) => { signature: string; key: string }) => {
    const decoded = decodeAirdropWriteToken(writeToken)!
    return encodeAirdropWriteToken({ ...decoded, ...change(decoded) })
  }

  it('accepts COSE_Sign1 wrapped in CBOR tag 18', async () => {
    const { token: t } = await writeTokenFor(testSigner(1))
    const tagged = withSignature(t, ({ signature, key }) => ({ signature: `d2${signature}`, key }))
    expect(verifyWriteToken(tagged, { site: TEST_SITE }).creatorStakeKey).toBe(testSigner(1).stakeKey)
  })

  it('accepts upper-case hex in the signature and the key', async () => {
    const { token: t } = await writeTokenFor(testSigner(1))
    const upper = withSignature(t, ({ signature, key }) => ({ signature: signature.toUpperCase(), key: key.toUpperCase() }))
    expect(verifyWriteToken(upper, { site: TEST_SITE }).creatorStakeKey).toBe(testSigner(1).stakeKey)
    const both = withSignature(t, ({ signature, key }) => ({ signature: `D2${signature.toUpperCase()}`, key }))
    expect(verifyWriteToken(both, { site: TEST_SITE }).creatorStakeKey).toBe(testSigner(1).stakeKey)
  })

  it('still refuses another tag, or a tagged signature by another key', async () => {
    const { token: t } = await writeTokenFor(testSigner(1))
    expect(() => verifyWriteToken(withSignature(t, ({ signature, key }) => ({ signature: `d3${signature}`, key })), { site: TEST_SITE })).toThrow(WriteAuthError)
    const { token: other } = await writeTokenFor(testSigner(2))
    const foreign = decodeAirdropWriteToken(other)!
    expect(() => verifyWriteToken(withSignature(t, () => ({ signature: `d2${foreign.signature}`, key: foreign.key })), { site: TEST_SITE })).toThrow(WriteAuthError)
  })
})

describe('POST /api/airdrops (write token check)', () => {
  it('accepts a valid token and stores nothing', async () => {
    const a = await newAirdrop()
    const r = await checkToken(a.writeToken)
    expect(r.status).toBe(200)
    expect(r.body.creatorStakeKey).toBe(CREATOR.stakeKey)
    expect(Date.parse(r.body.expiresAt as string)).toBeGreaterThan(Date.now() + WRITE_TOKEN_TTL_MS - 60_000)
    expect(await rowCounts()).toEqual(NO_ROWS)
    expect(tokenRow).not.toHaveBeenCalled()
    expect(chain.getTxOutputs).not.toHaveBeenCalled()
  })

  it('answers the same for the same token again (a retry), still storing nothing', async () => {
    const a = await newAirdrop()
    expect((await checkToken(a.writeToken)).status).toBe(200)
    expect((await checkToken(a.writeToken)).status).toBe(200)
    expect(await rowCounts()).toEqual(NO_ROWS)
  })

  describe('answers 401 and stores nothing', () => {
    const cases: [string, () => Promise<string | undefined>][] = [
      ['without a token (the old unauthenticated create)', async () => undefined],
      ['for a malformed token', async () => 'not-a-token'],
      ['for a token signed by another key', async () => (await writeTokenFor(CREATOR, { signData: (p) => OTHER.signData(p) })).token],
      [
        "for another key signing with the creator's address in the header",
        async () => (await writeTokenFor(CREATOR, { signData: (p) => OTHER.signData(p, Buffer.from([0xe1, ...CREATOR.credential]).toString('hex')) })).token,
      ],
      ['for a claim changed after signing (stake key)', async () => tampered((await newAirdrop()).writeToken, { creatorStakeKey: OTHER.stakeKey })],
      ['for a claim changed after signing (time)', async () => tampered((await newAirdrop()).writeToken, { issuedAt: new Date().toISOString() })],
      ['for a claim changed after signing (site)', async () => tampered((await newAirdrop()).writeToken, { site: 'localhost:3001' })],
      ['for a stale token', async () => (await writeTokenFor(CREATOR, { now: Date.now() - WRITE_TOKEN_TTL_MS - 1000 })).token],
      ['for a token issued in the future', async () => (await writeTokenFor(CREATOR, { now: Date.now() + 60 * 60_000 })).token],
      ['for a testnet key', async () => (await writeTokenFor(testSigner(1, 0))).token],
      ['for a token made for another site', async () => (await writeTokenFor(CREATOR, { site: 'evil.example' })).token],
    ]
    for (const [name, make] of cases) {
      it(name, async () => {
        const r = await checkToken(await make())
        expect(r.status).toBe(401)
        expect(await rowCounts()).toEqual(NO_ROWS)
      })
    }
  })

  it('accepts a token issued a little in the future (a fast device clock)', async () => {
    const { token: writeToken } = await writeTokenFor(CREATOR, { now: Date.now() + 5 * 60_000 })
    expect((await checkToken(writeToken)).status).toBe(200)
  })


  it('rate limits checks per IP', async () => {
    const a = await newAirdrop()
    for (let i = 0; i < 10; i++) expect((await checkToken(a.writeToken)).status).toBe(200)
    const r = await checkToken(a.writeToken)
    expect(r.status).toBe(429)
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0)
    expect((await checkToken(a.writeToken, '198.51.100.7')).status).toBe(200)
  })

  it('still serves GET and refuses other methods', async () => {
    expect((await callRoute(listRoute)).status).toBe(200)
    const r = await callRoute(listRoute, { method: 'DELETE' })
    expect(r.status).toBe(405)
    expect(r.headers.allow).toBe('GET, POST')
  })
})

describe('POST /api/airdrops/:id/txs', () => {
  it('creates the airdrop with its first verified tx, fills the token row and lists it', async () => {
    const a = await newAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }, { stake: B, qty: '250' }]))

    const r = await postTx(a, hash(1), claim([A, '100'], [B, 250]))
    expect(r).toMatchObject({ status: 201, body: { status: 'recorded', duplicate: false, recipientCount: 2, totalQty: '350' } })

    expect(await rowOf(a.id)).toMatchObject({ status: 'active', txCount: 1, recipientCount: 2, totalQty: '350', creatorStakeKey: CREATOR.stakeKey, tokenId: TOKEN, method: 'holders' })
    expect(tokenRow).toHaveBeenCalledWith(TOKEN)
    const detail = await callRoute<AirdropDetailResponse>(detailRoute, { query: { airdrop_id: a.id } })
    expect(detail.body.txs).toMatchObject([{ txHash: hash(1), recipientCount: 2, totalQty: '350' }])
    const recipients = await callRoute<AirdropRecipientsResponse>(recipientsRoute, { query: { airdrop_id: a.id } })
    expect(recipients.body.items.map((i) => [i.stakeKey, i.qty]).sort()).toEqual([[stakeKeyOf(A), '100'], [stakeKeyOf(B), '250']].sort())
    expect((await callRoute<AirdropListResponse>(listRoute)).body.items.map((i) => i.id)).toEqual([a.id])
  })

  it('reuses an existing token row', async () => {
    const first = await newAirdrop()
    const second = await newAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
    chain.txs.set(hash(2), payoutTx(hash(2), FROM, TOKEN, [{ stake: B, qty: '100' }]))
    expect((await postTx(first, hash(1), claim([A, '100']))).status).toBe(201)
    tokenRow.mockClear()
    expect((await postTx(second, hash(2), claim([B, '100']))).status).toBe(201)
    expect(tokenRow).not.toHaveBeenCalled()
  })

  it('accumulates totals over several txs and keeps quantities beyond 2^53 exact', async () => {
    const a = await newAirdrop()
    const big = '123456789012345678901234567890'
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: big }]))
    chain.txs.set(hash(2), payoutTx(hash(2), FROM, TOKEN, [{ stake: B, qty: '10' }, { stake: C, qty: '5' }]))
    expect((await postTx(a, hash(1), claim([A, big]))).status).toBe(201)
    expect((await postTx(a, hash(2), claim([B, '10'], [C, '5']))).status).toBe(201)
    expect(await rowOf(a.id)).toMatchObject({ txCount: 2, recipientCount: 3, totalQty: '123456789012345678901234567905' })
  })

  it('creates the row once when two first txs arrive together', async () => {
    const a = await newAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
    chain.txs.set(hash(2), payoutTx(hash(2), FROM, TOKEN, [{ stake: B, qty: '7' }]))
    const results = await Promise.all([postTx(a, hash(1), claim([A, '100'])), postTx(a, hash(2), claim([B, '7']))])
    expect(results.map((r) => r.status)).toEqual([201, 201])
    expect(await rowOf(a.id)).toMatchObject({ txCount: 2, recipientCount: 2, totalQty: '107' })
  })

  it('stores the same tx once when posted twice, even concurrently', async () => {
    const a = await newAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))

    const [first, second] = await Promise.all([postTx(a, hash(1), claim([A, '100'])), postTx(a, hash(1), claim([A, '100']))])
    expect([first.status, second.status].sort()).toEqual([200, 201])
    const again = await postTx(a, hash(1).toUpperCase(), claim([A, '100']))
    expect(again).toMatchObject({ status: 200, body: { status: 'recorded', duplicate: true } })

    expect(await storedTxs(a.id)).toHaveLength(1)
    expect(await storedRecipients(a.id)).toHaveLength(1)
    expect(await rowOf(a.id)).toMatchObject({ txCount: 1, recipientCount: 1, totalQty: '100' })
  })

  it('answers 202 with a retry hint while the chain has not indexed the tx, storing nothing', async () => {
    const a = await newAirdrop()
    const r = await postTx(a, hash(9), claim([A, '100']))
    expect(r).toMatchObject({ status: 202, body: { status: 'pending', retryAfter: 10 } })
    expect(r.headers['retry-after']).toBe('10')
    expect(chain.getTxOutputs).toHaveBeenCalledTimes(3) // brief polling inside the request
    expect(await rowCounts()).toEqual(NO_ROWS)
  })

  describe('rejects with 422 and stores nothing when the tx does not match the claim', () => {
    const cases: [string, () => ChainTx, ReturnType<typeof claim>][] = [
      ['wrong quantity', () => payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '99' }]), claim([A, '100'])],
      ['wrong token', () => payoutTx(hash(1), FROM, 'f'.repeat(56) + '01', [{ stake: A, qty: '100' }]), claim([A, '100'])],
      ['ADA instead of the token', () => payoutTx(hash(1), FROM, 'lovelace', [{ stake: A, qty: '100' }]), claim([A, '100'])],
      ['wrong sender', () => payoutTx(hash(1), baseAddressOfSigner(OTHER), TOKEN, [{ stake: A, qty: '100' }]), claim([A, '100'])],
      ['a recipient the tx does not pay', () => payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]), claim([A, '100'], [B, '100'])],
      ['a claim leaving out a recipient', () => payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }, { stake: B, qty: '100' }]), claim([A, '100'])],
      ['a tx whose scripts failed (no inputs or outputs created)', () => ({ txHash: hash(1), inputs: [], outputs: [] }), claim([A, '100'])],
    ]

    for (const [name, tx, claimed] of cases) {
      it(name, async () => {
        const a = await newAirdrop()
        chain.txs.set(hash(1), tx())
        const r = await postTx(a, hash(1), claimed)
        expect(r.status).toBe(422)
        expect(await rowCounts()).toEqual(NO_ROWS)
      })
    }

    it('the creator claimed as a recipient', async () => {
      const a = await newAirdrop()
      chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
      const r = await postTx(a, hash(1), [...claim([A, '100']), { stakeKey: CREATOR.stakeKey, qty: '999999999000' }])
      expect(r.status).toBe(422)
      expect(await rowCounts()).toEqual(NO_ROWS)
    })
  })

  it('answers 422 for a token the chain does not know, storing nothing', async () => {
    const a = await newAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
    tokenRow.mockRejectedValueOnce({ status_code: 404 })
    expect(await postTx(a, hash(1), claim([A, '100']))).toMatchObject({ status: 422, body: { error: 'Unknown token' } })
    expect(await rowCounts()).toEqual(NO_ROWS)
  })

  it('answers 409 when a recorded tx is posted again with other recipients, keeping the stored ones', async () => {
    const a = await newAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }, { stake: B, qty: '50' }]))
    expect((await postTx(a, hash(1), claim([A, '100'], [B, '50']))).status).toBe(201)
    expect(await postTx(a, hash(1), claim([A, '100']))).toMatchObject({ status: 409, body: { error: 'Transaction is already recorded with other recipients' } })
    expect((await postTx(a, hash(1), claim([A, '100'], [B, '51']))).status).toBe(409)
    expect((await postTx(a, hash(1), claim([B, '50'], [A, '100']))).status).toBe(200) // order doesn't matter
    expect(await storedRecipients(a.id)).toHaveLength(2)
  })

  it('lets the ADA service fee output go unclaimed', async () => {
    const a = await newAirdrop('lovelace')
    const tx = payoutTx(hash(1), FROM, 'lovelace', [{ stake: A, qty: 1_500_000 }])
    tx.outputs.push({ address: WALLETS['ADDRESSES']['DEV'], amount: [lovelace(2_000_000)] })
    chain.txs.set(hash(1), tx)
    expect((await postTx(a, hash(1), claim([A, 1_500_000]))).status).toBe(201)
  })

  it('records the fee wallet as a recipient next to its fee output (ADA airdrop)', async () => {
    const a = await newAirdrop('lovelace')
    const tx = payoutTx(hash(1), FROM, 'lovelace', [{ stake: A, qty: 1_500_000 }])
    tx.outputs.unshift({ address: WALLETS['ADDRESSES']['DEV'], amount: [lovelace(2_000_000)] })
    tx.outputs.push({ address: WALLETS['ADDRESSES']['DEV'], amount: [lovelace(1_500_000)] })
    chain.txs.set(hash(1), tx)
    const r = await postTx(a, hash(1), [...claim([A, 1_500_000]), { stakeKey: WALLETS['STAKE_KEYS']['DEV'], qty: '1500000' }])
    expect(r).toMatchObject({ status: 201, body: { totalQty: '3000000', recipientCount: 2 } })
  })

  it('refuses unclaimed airdrop tokens to the fee wallet (the fee is ADA)', async () => {
    const a = await newAirdrop()
    const tx = payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }])
    tx.outputs.push({ address: WALLETS['ADDRESSES']['DEV'], amount: [lovelace(1_200_000), token('5000')] })
    chain.txs.set(hash(1), tx)
    expect((await postTx(a, hash(1), claim([A, '100']))).status).toBe(422)
    expect(await rowCounts()).toEqual(NO_ROWS)
  })

  it('stores stake keys in lower case', async () => {
    const a = await newAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
    expect((await postTx(a, hash(1), [{ stakeKey: stakeKeyOf(A).toUpperCase(), qty: '100' }])).status).toBe(201)
    expect((await storedRecipients(a.id))[0].stakeKey).toBe(stakeKeyOf(A))
  })

  it('answers 409 for a tx already recorded under another airdrop', async () => {
    const first = await newAirdrop()
    const second = await newAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
    expect((await postTx(first, hash(1), claim([A, '100']))).status).toBe(201)
    expect((await postTx(second, hash(1), claim([A, '100']))).status).toBe(409)
    expect(await rowOf(second.id)).toBeUndefined()
  })

  it('answers 503 with Retry-After when the chain API is rate limited', async () => {
    const a = await newAirdrop()
    chain.getTxOutputs.mockRejectedValueOnce({ status_code: 429 })
    const r = await postTx(a, hash(1), claim([A, '100']))
    expect(r.status).toBe(503)
    expect(r.headers['retry-after']).toBe('30')
  })

  it('validates the body', async () => {
    const a = await newAirdrop()
    const tooMany = Array.from({ length: 251 }, (_, i) => ({ stakeKey: stakeKeyOf(i), qty: '1' }))
    expect((await postTx(a, 'abc', claim([A, '1']))).status).toBe(400)
    expect((await postTx(a, hash(1), [])).status).toBe(400)
    expect((await postTx(a, hash(1), tooMany)).status).toBe(400)
    expect((await postTx(a, hash(1), claim([A, '1'], [A, '2']))).status).toBe(400)
    expect((await postTx(a, hash(1), claim([A, '0']))).status).toBe(400)
    expect((await postTx(a, hash(1), claim([A, '1.5']))).status).toBe(400)
    expect((await postTx(a, hash(1), claim([A, -1]))).status).toBe(400)
    expect(chain.getTxOutputs).not.toHaveBeenCalled()
  })

  it('records into a pending airdrop made by the code before #135, for its creator', async () => {
    await db.insert(tokens).values({ tokenId: TOKEN, name: 'HOSKY', decimals: 0 })
    const oldId = newAirdropId()
    await db.insert(airdrops).values({ id: oldId, creatorStakeKey: CREATOR.stakeKey, tokenId: TOKEN, method: 'holders' }) // status defaults to pending
    const { token: writeToken } = await writeTokenFor(CREATOR, { airdropId: oldId, tokenId: TOKEN })
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
    expect((await postTx({ id: oldId, writeToken }, hash(1), claim([A, '100']))).status).toBe(201)
    expect(await rowOf(oldId)).toMatchObject({ status: 'active', txCount: 1, totalQty: '100' })
  })

  it('answers 409 when completing a pending airdrop made by the code before #135, leaving it unchanged', async () => {
    await db.insert(tokens).values({ tokenId: TOKEN, name: 'HOSKY', decimals: 0 })
    const oldId = newAirdropId()
    await db.insert(airdrops).values({ id: oldId, creatorStakeKey: CREATOR.stakeKey, tokenId: TOKEN, method: 'holders' }) // status defaults to pending
    const { token: writeToken } = await writeTokenFor(CREATOR, { airdropId: oldId, tokenId: TOKEN })
    expect(await complete({ id: oldId, writeToken })).toMatchObject({ status: 409, body: { error: 'Airdrop has no verified transactions yet' } })
    expect(await rowOf(oldId)).toMatchObject({ status: 'pending', txCount: 0 })
    // someone else's token for that id is told the id is taken
    const { token: otherToken } = await writeTokenFor(OTHER, { airdropId: oldId, tokenId: TOKEN })
    expect(await complete({ id: oldId, writeToken: otherToken })).toMatchObject({ status: 409, body: { error: 'This airdrop id belongs to another airdrop' } })
  })

  it('answers 409 for a legacy airdrop without looking up the chain, storing nothing', async () => {
    await db.insert(tokens).values({ tokenId: 'lovelace', name: 'ADA', decimals: 6 })
    const legacyId = newAirdropId()
    await db.insert(airdrops).values({ id: legacyId, creatorStakeKey: CREATOR.stakeKey, tokenId: 'lovelace', totalQty: '5', status: 'completed', legacy: true })
    const { token: writeToken } = await writeTokenFor(CREATOR, { airdropId: legacyId, tokenId: 'lovelace' })
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, 'lovelace', [{ stake: A, qty: '100' }]))
    expect((await postTx({ id: legacyId, writeToken }, hash(1), claim([A, '100']))).status).toBe(409)
    expect(chain.getTxOutputs).not.toHaveBeenCalled()
    expect(await storedTxs(legacyId)).toEqual([])
    expect(await complete({ id: legacyId, writeToken })).toMatchObject({ status: 409, body: { error: 'Legacy airdrops are already completed' } })
    expect(await rowOf(legacyId)).toMatchObject({ legacy: true, txCount: 0, totalQty: '5', status: 'completed' })
  })

  it('answers 404 for a bad id and 405 for GET', async () => {
    expect((await postTx({ id: 'x'.repeat(65) }, hash(1), claim([A, '1']))).status).toBe(404)
    expect((await callRoute(txsRoute, { query: { airdrop_id: 'x' } })).status).toBe(405)
  })

  it('answers 503 without a database', async () => {
    currentDb = null
    expect(await postTx(await newAirdrop(), hash(1), claim([A, '1']))).toMatchObject({
      status: 503,
      body: { error: 'Database not configured', code: 'db_unavailable' },
    })
  })
})

describe('write auth on /txs and /complete (#135)', () => {
  const recordedAirdrop = async () => {
    const a = await newAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
    expect((await postTx(a, hash(1), claim([A, '100']))).status).toBe(201)
    chain.getTxOutputs.mockClear()
    tokenRow.mockClear()
    return a
  }

  it('answers 401 without a token, before any chain lookup, storing nothing', async () => {
    const a = await newAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
    expect((await postTx({ id: a.id }, hash(1), claim([A, '100']))).status).toBe(401)
    expect((await postTx({ id: a.id, writeToken: 'garbage' }, hash(1), claim([A, '100']))).status).toBe(401)
    expect(chain.getTxOutputs).not.toHaveBeenCalled()
    expect(await rowCounts()).toEqual(NO_ROWS)
  })

  it("won't record into another creator's airdrop, even with a tx carrying their stake credential", async () => {
    const victim = await recordedAirdrop()
    // A tx from an address that pays with OTHER's payment key but carries the creator's stake credential.
    const mixed = Buffer.from([0x01, ...OTHER.credential, ...CREATOR.credential])
    const { bech32 } = await import('bech32')
    const fromMixed = bech32.encode('addr', bech32.toWords(mixed), 1023)
    chain.txs.set(hash(2), payoutTx(hash(2), fromMixed, TOKEN, [{ stake: B, qty: '1' }]))
    const attacker = await writeTokenFor(OTHER, { airdropId: victim.id, tokenId: TOKEN })
    expect((await postTx({ id: victim.id }, hash(2), claim([B, '1']))).status).toBe(401)
    expect((await postTx({ id: victim.id, writeToken: attacker.token }, hash(2), claim([B, '1']))).status).toBe(409)
    expect(chain.getTxOutputs).not.toHaveBeenCalled()
    expect(await rowOf(victim.id)).toMatchObject({ txCount: 1, totalQty: '100' })
  })

  it("won't create a decoy airdrop for someone else's stake key", async () => {
    const decoy = await writeTokenFor(OTHER, { tokenId: TOKEN })
    // OTHER can only claim to be OTHER: a tx paid by the creator fails the sender check.
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
    expect((await postTx({ id: decoy.airdropId, writeToken: decoy.token }, hash(1), claim([A, '100']))).status).toBe(422)
    // and a token naming the creator but signed by OTHER is refused outright
    const forged = await writeTokenFor(CREATOR, { tokenId: TOKEN, signData: (p) => OTHER.signData(p) })
    expect((await postTx({ id: forged.airdropId, writeToken: forged.token }, hash(1), claim([A, '100']))).status).toBe(401)
    expect(await rowCounts()).toEqual(NO_ROWS)
    // the creator's own airdrop still records it
    expect((await postTx(await newAirdrop(), hash(1), claim([A, '100']))).status).toBe(201)
  })

  it("one wallet token records into each of that wallet's airdrops", async () => {
    const a = await recordedAirdrop()
    const b = await newAirdrop()
    chain.txs.set(hash(2), payoutTx(hash(2), FROM, TOKEN, [{ stake: B, qty: '5' }]))
    // b's token is the same wallet's proof: it records into a as well
    expect((await postTx({ id: a.id, writeToken: b.writeToken }, hash(2), claim([B, '5']))).status).toBe(201)
    expect((await complete({ id: a.id, writeToken: b.writeToken })).status).toBe(200)
  })

  it('answers 400 for a bad airdrop id, token or method in the request, storing nothing', async () => {
    const a = await newAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
    for (const bad of [{ id: 'short' }, { id: 'x'.repeat(21) }, { tokenId: 'nope' }, { method: 'airdrop-all' }]) {
      expect((await postTx({ ...a, ...bad }, hash(1), claim([A, '100']))).status).toBe(400)
    }
    expect(await rowCounts()).toEqual(NO_ROWS)
    expect(chain.getTxOutputs).not.toHaveBeenCalled()
  })

  it("answers 409 for another wallet's token on the creator's airdrop, before any chain lookup", async () => {
    const a = await recordedAirdrop()
    const theirs = await writeTokenFor(OTHER)
    chain.getTxOutputs.mockClear()
    chain.txs.set(hash(2), payoutTx(hash(2), FROM, TOKEN, [{ stake: B, qty: '5' }]))
    expect((await postTx({ id: a.id, writeToken: theirs.token }, hash(2), claim([B, '5']))).status).toBe(409)
    expect((await complete({ id: a.id, writeToken: theirs.token })).status).toBe(409)
    expect(chain.getTxOutputs).not.toHaveBeenCalled()
    expect(await rowOf(a.id)).toMatchObject({ txCount: 1, status: 'active' })
  })

  it('answers 401 for an expired token, and records again with a fresh proof for the same airdrop', async () => {
    const a = await recordedAirdrop()
    const old = await writeTokenFor(CREATOR, { airdropId: a.id, tokenId: TOKEN, now: Date.now() - WRITE_TOKEN_TTL_MS - 1 })
    chain.txs.set(hash(2), payoutTx(hash(2), FROM, TOKEN, [{ stake: B, qty: '5' }]))
    expect((await postTx({ id: a.id, writeToken: old.token }, hash(2), claim([B, '5']))).status).toBe(401)
    const fresh = await writeTokenFor(CREATOR, { airdropId: a.id, tokenId: TOKEN })
    expect((await postTx({ id: a.id, writeToken: fresh.token }, hash(2), claim([B, '5']))).status).toBe(201)
    expect(await rowOf(a.id)).toMatchObject({ txCount: 2, totalQty: '105' })
  })

  it("answers 409 when the request's token or method differ from the stored airdrop", async () => {
    const a = await recordedAirdrop()
    chain.txs.set(hash(2), payoutTx(hash(2), FROM, 'lovelace', [{ stake: B, qty: 5_000_000 }]))
    expect((await postTx({ id: a.id, writeToken: a.writeToken, tokenId: 'lovelace' }, hash(2), claim([B, 5_000_000]))).status).toBe(409)
    expect((await postTx({ id: a.id, writeToken: a.writeToken, method: null }, hash(2), claim([B, 5_000_000]))).status).toBe(409)
    expect(chain.getTxOutputs).not.toHaveBeenCalled()
  })

  it('answers 429 once the total chain budget is spent, across IPs, before any lookup', async () => {
    const a = await newAirdrop()
    await db.insert(writeRateLimits).values({ bucket: 'chain-writes', windowStart: new Date(), count: CHAIN_WRITES_PER_MINUTE.total })
    const r = await postTx(a, hash(1), claim([A, '100']), '192.0.2.99')
    expect(r.status).toBe(429)
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0)
    expect(chain.getTxOutputs).not.toHaveBeenCalled()
  })

  it('fails closed with 503 when the counter table is missing (migration 0002 not run), storing nothing', async () => {
    const other = await createTestDb()
    currentDb = other.db
    try {
      await other.db.execute(sql`DROP TABLE write_rate_limits`)
      const a = await newAirdrop()
      chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
      expect(await postTx(a, hash(1), claim([A, '100']))).toMatchObject({ status: 503, body: { code: 'db_unavailable' } })
      expect(chain.getTxOutputs).not.toHaveBeenCalled()
      expect(await other.db.select().from(airdrops)).toEqual([])
      expect(await other.db.select().from(airdropTxs)).toEqual([])
    } finally {
      currentDb = db
      await other.close()
    }
  })

  const setBucket = (bucket: string, count: number) => db.insert(writeRateLimits).values({ bucket, windowStart: new Date(), count })
  const bucketCounts = async () => Object.fromEntries((await db.select().from(writeRateLimits)).map((r) => [r.bucket, r.count]))

  it('charges chain calls, not requests: a tx not indexed yet spends three lookups', async () => {
    const a = await newAirdrop()
    expect((await postTx(a, hash(1), claim([A, '1']), '192.0.2.10')).status).toBe(202)
    expect(chain.getTxOutputs).toHaveBeenCalledTimes(3)
    expect(await bucketCounts()).toEqual({ 'chain-writes:ip:192.0.2.10': 6, [`chain-writes:creator:${CREATOR.stakeKey}`]: 6, 'chain-writes': 6 })
  })

  it("charges a new token's metadata read", async () => {
    const a = await newAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
    expect((await postTx(a, hash(1), claim([A, '100']), '192.0.2.10')).status).toBe(201)
    expect((await bucketCounts())['chain-writes']).toBe(2 + 3)
  })

  it('answers 429 before any lookup once an IP has spent its budget; other IPs go on', async () => {
    const a = await newAirdrop()
    await setBucket('chain-writes:ip:192.0.2.10', CHAIN_WRITES_PER_MINUTE.ip)
    expect((await postTx(a, hash(1), claim([A, '1']), '192.0.2.10')).status).toBe(429)
    expect(chain.getTxOutputs).not.toHaveBeenCalled()
    expect((await postTx(a, hash(1), claim([A, '1']), '192.0.2.11')).status).toBe(202)
  })

  it('counts an IPv6 client by its /64', async () => {
    const a = await newAirdrop()
    await setBucket('chain-writes:ip:2001:db8:1:2::/64', CHAIN_WRITES_PER_MINUTE.ip)
    expect((await postTx(a, hash(1), claim([A, '1']), '2001:db8:1:2:aaaa::1')).status).toBe(429)
    expect((await postTx(a, hash(1), claim([A, '1']), '2001:db8:1:3::1')).status).toBe(202)
  })

  it('answers 429 once a creator key has spent its budget, from any IP; other creators go on', async () => {
    const a = await newAirdrop()
    await setBucket(`chain-writes:creator:${CREATOR.stakeKey}`, CHAIN_WRITES_PER_MINUTE.creator)
    expect((await postTx(a, hash(1), claim([A, '1']), '192.0.2.30')).status).toBe(429)
    expect(chain.getTxOutputs).not.toHaveBeenCalled()
    expect((await postTx(await newAirdrop(TOKEN, OTHER), hash(1), claim([A, '1']), '192.0.2.31')).status).toBe(202)
  })

  it('stops polling with 202 when the budget runs out mid-lookup', async () => {
    const a = await newAirdrop()
    await setBucket('chain-writes:ip:192.0.2.10', CHAIN_WRITES_PER_MINUTE.ip - 2)
    expect((await postTx(a, hash(1), claim([A, '1']), '192.0.2.10')).status).toBe(202)
    expect(chain.getTxOutputs).toHaveBeenCalledTimes(1)
  })

  it('keeps the total under half the chain provider rate', () => {
    expect(CHAIN_WRITES_PER_MINUTE.total).toBeLessThanOrEqual((5 * 60) / 2)
    expect(CHAIN_WRITES_PER_MINUTE.ip).toBeLessThan(CHAIN_WRITES_PER_MINUTE.total)
    expect(CHAIN_WRITES_PER_MINUTE.creator).toBeLessThan(CHAIN_WRITES_PER_MINUTE.total)
  })
})

describe('ipBucket', () => {
  it.each([
    ['192.0.2.1', '192.0.2.1'],
    ['::ffff:192.0.2.1', '192.0.2.1'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:0db8:0001:0002::1', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['fe80::1%en0', 'fe80:0:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
  ])('%s → %s', (ip, bucket) => expect(ipBucket(ip)).toBe(bucket))
})

describe('dbRateLimitWait', () => {
  it('counts per bucket in one-minute windows', async () => {
    for (let i = 0; i < 3; i++) expect(await dbRateLimitWait(db, 'b1', 3)).toBe(0)
    const wait = await dbRateLimitWait(db, 'b1', 3)
    expect(wait).toBeGreaterThan(0)
    expect(wait).toBeLessThanOrEqual(60)
    expect(await dbRateLimitWait(db, 'b2', 3)).toBe(0)
    await db.update(writeRateLimits).set({ windowStart: sql`now() - interval '61 seconds'` }).where(eq(writeRateLimits.bucket, 'b1'))
    expect(await dbRateLimitWait(db, 'b1', 3)).toBe(0) // a new window
  })

  it('counts several units at once', async () => {
    expect(await dbRateLimitWait(db, 'u', 5, { units: 2 })).toBe(0)
    expect(await dbRateLimitWait(db, 'u', 5, { units: 2 })).toBe(0)
    expect(await dbRateLimitWait(db, 'u', 5, { units: 2 })).toBeGreaterThan(0)
  })

  it('drops buckets idle for an hour when a sweeping bucket starts a window, and only then', async () => {
    await db.insert(writeRateLimits).values({ bucket: 'old', windowStart: new Date(Date.now() - 2 * 3600_000), count: 5 })
    expect(await dbRateLimitWait(db, 'no-sweep', 3)).toBe(0)
    expect((await db.select().from(writeRateLimits)).map((r) => r.bucket).sort()).toEqual(['no-sweep', 'old'])
    expect(await dbRateLimitWait(db, 'fresh', 3, { sweepIdle: true })).toBe(0)
    expect((await db.select().from(writeRateLimits)).map((r) => r.bucket).sort()).toEqual(['fresh', 'no-sweep'])
  })
})

describe('POST /api/airdrops/:id/complete', () => {
  it('completes only after a verified tx, and later txs are still recorded', async () => {
    const a = await newAirdrop('lovelace')
    expect(await complete(a)).toMatchObject({ status: 409, body: { error: 'Airdrop has no verified transactions yet' } })
    expect(await rowCounts()).toEqual(NO_ROWS)

    chain.txs.set(hash(1), payoutTx(hash(1), FROM, 'lovelace', [{ stake: A, qty: 1_500_000 }]))
    expect((await postTx(a, hash(1), claim([A, 1_500_000]))).status).toBe(201)
    expect(await complete({ id: a.id })).toMatchObject({ status: 401 })
    expect(await complete(a)).toMatchObject({ status: 200, body: { id: a.id, status: 'completed' } })

    chain.txs.set(hash(2), {
      txHash: hash(2),
      inputs: [{ address: FROM, amount: [lovelace(10_000_000)] }],
      outputs: [{ address: baseAddressOf(B), amount: [lovelace(2_000_000), token('5')] }],
    })
    expect((await postTx(a, hash(2), claim([B, '2000000']))).status).toBe(201)
    expect(await rowOf(a.id)).toMatchObject({ status: 'completed', txCount: 2, totalQty: '3500000' })
  })

  it("won't complete another creator's airdrop", async () => {
    const a = await newAirdrop()
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
    expect((await postTx(a, hash(1), claim([A, '100']))).status).toBe(201)
    const theirs = await writeTokenFor(OTHER, { airdropId: a.id, tokenId: TOKEN })
    expect((await complete({ id: a.id, writeToken: theirs.token })).status).toBe(409)
    expect(await rowOf(a.id)).toMatchObject({ status: 'active' })
  })
})

describe('no row without a tx verified on mainnet (#135)', () => {
  // Previews share the production database: none of these may leave anything behind.
  const MOCK_WALLET = testSigner(7) // a mock wallet's key: valid signatures, but its txs never reach mainnet
  const mockFrom = baseAddressOfSigner(MOCK_WALLET)

  it('a mock wallet whose tx is not on mainnet', async () => {
    const { token: writeToken, airdropId } = await writeTokenFor(MOCK_WALLET, { tokenId: TOKEN })
    expect((await checkToken(writeToken)).status).toBe(200)
    // a mock ledger's tx hash: the mainnet chain API doesn't know it
    expect((await postTx({ id: airdropId, writeToken }, hash(42), claim([A, '100']))).status).toBe(202)
    expect((await complete({ id: airdropId, writeToken })).status).toBe(409)
    expect(await rowCounts()).toEqual(NO_ROWS)
  })

  it('a testnet key', async () => {
    const testnet = testSigner(7, 0)
    const { token: writeToken, airdropId } = await writeTokenFor(testnet, { tokenId: TOKEN })
    expect((await checkToken(writeToken)).status).toBe(401)
    chain.txs.set(hash(1), payoutTx(hash(1), mockFrom, TOKEN, [{ stake: A, qty: '100' }]))
    expect((await postTx({ id: airdropId, writeToken }, hash(1), claim([A, '100']))).status).toBe(401)
    expect((await complete({ id: airdropId, writeToken })).status).toBe(401)
    expect(await rowCounts()).toEqual(NO_ROWS)
  })

  it('a tx from a testnet chain (a Preview pointed at preprod, or a stub)', async () => {
    const { token: writeToken, airdropId } = await writeTokenFor(MOCK_WALLET, { tokenId: TOKEN })
    const tx = payoutTx(hash(1), mockFrom, TOKEN, [{ stake: A, qty: '100' }])
    const { bech32 } = await import('bech32')
    const toTestnet = (address: string) => {
      const bytes = bech32.fromWords(bech32.decode(address, 1023).words)
      return bech32.encode('addr_test', bech32.toWords([bytes[0] & 0xf0, ...bytes.slice(1)]), 1023)
    }
    chain.txs.set(hash(1), { ...tx, inputs: tx.inputs.map((u) => ({ ...u, address: toTestnet(u.address) })), outputs: tx.outputs.map((u) => ({ ...u, address: toTestnet(u.address) })) })
    expect(await postTx({ id: airdropId, writeToken }, hash(1), claim([A, '100']))).toMatchObject({ status: 422, body: { error: 'Transaction is not a mainnet transaction' } })
    expect(await rowCounts()).toEqual(NO_ROWS)
  })

  it('a script with no wallet at all (no token, or a made-up one)', async () => {
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
    const id = newAirdropId()
    expect((await checkToken()).status).toBe(401)
    expect((await callRoute(listRoute, { method: 'POST', body: { creatorStakeKey: CREATOR.stakeKey, tokenId: TOKEN, method: 'holders' } })).status).toBe(401)
    expect((await postTx({ id }, hash(1), claim([A, '100']))).status).toBe(401)
    expect((await postTx({ id, writeToken: 'eyJjbGFpbSI6e319' }, hash(1), claim([A, '100']))).status).toBe(401)
    expect((await complete({ id })).status).toBe(401)
    expect(chain.getTxOutputs).not.toHaveBeenCalled()
    expect(await rowCounts()).toEqual(NO_ROWS)
  })
})
