import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { bech32 } from 'bech32'
import { baseAddressOf, lovelace, payoutTx, stakeKeyOf, token, TOKEN } from './testing/chainFixtures'
import { callRoute, createTestDb } from './testing/routeHarness'
import { baseAddressOfSigner, testSigner, writeTokenFor } from './testing/writeTokenWallet'
import { airdropRecipients, airdrops, airdropTxs } from './schema'
import { WALLETS } from '@/constants'
import type { Db } from './types'

// Regression tests for the write API hardening (#135). They speak both the old API (create body) and
// the new one (write token), so they also show each check failing on the code before it.

const chain = vi.hoisted(() => ({ txs: new Map<string, unknown>(), getTxOutputs: undefined as unknown as Mock<(hash: string) => Promise<unknown>> }))
chain.getTxOutputs = vi.fn(async (hash: string) => chain.txs.get(hash) ?? null)

let currentDb: Db | null = null
vi.mock('@/db/client', () => ({ getDb: () => currentDb }))
vi.mock('@/functions/backend/chainTx', () => ({ blockfrostChainTxSource: { getTxOutputs: (h: string) => chain.getTxOutputs(h) } }))
vi.mock('@/functions/sleep', () => ({ sleep: async () => undefined }))
vi.mock('@/functions/backend/airdropTokenRow', () => ({ airdropTokenRow: async (tokenId: string) => ({ tokenId, name: 'T', ticker: '', decimals: 0, thumb: '' }) }))

import listRoute from '@/pages/api/airdrops'
import txsRoute from '@/pages/api/airdrops/[airdrop_id]/txs'
import completeRoute from '@/pages/api/airdrops/[airdrop_id]/complete'

const CREATOR = testSigner(1)
const OTHER = testSigner(2)
const FROM = baseAddressOfSigner(CREATOR)
const A = 11
const hash = (n: number) => n.toString(16).padStart(64, '0')

let db: Db
let close: () => Promise<void>
let ip = 0
beforeAll(async () => {
  ;({ db, close } = await createTestDb())
})
afterAll(async () => close())
beforeEach(async () => {
  currentDb = db
  chain.txs.clear()
  chain.getTxOutputs.mockClear()
  await db.delete(airdrops)
})

const rows = async () => (await db.select().from(airdrops)).length + (await db.select().from(airdropTxs)).length + (await db.select().from(airdropRecipients)).length
const nextIp = () => `198.51.100.${++ip % 250}`

/** An airdrop as the creator starts one: a new id, and the wallet's token its writes carry. */
const start = async (tokenId = TOKEN, signer = CREATOR) => {
  const { token: writeToken, airdropId } = await writeTokenFor(signer, { tokenId })
  const r = await callRoute(listRoute, { method: 'POST', body: {}, headers: { authorization: `Bearer ${writeToken}` }, ip: nextIp() })
  return { id: airdropId, writeToken, status: r.status }
}
const postTx = (id: string, txHash: string, recipients: { stakeKey: string; qty: string }[], writeToken?: string) =>
  callRoute(txsRoute, {
    method: 'POST',
    query: { airdrop_id: id },
    body: { tokenId: TOKEN, method: 'holders', txHash, recipients },
    headers: writeToken ? { authorization: `Bearer ${writeToken}` } : {},
    ip: nextIp(),
  })

describe('write API hardening (#135)', () => {
  it('starting an airdrop stores nothing', async () => {
    const a = await start()
    expect([200, 201]).toContain(a.status)
    expect(await rows()).toBe(0)
  })

  it('1: a tx post needs the write token and stores nothing without it', async () => {
    const a = await start()
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
    expect((await postTx(a.id, hash(1), [{ stakeKey: stakeKeyOf(A), qty: '100' }])).status).toBe(401)
    expect(await rows()).toBe(0)
  })

  it('1: completing needs the write token', async () => {
    const a = await start()
    chain.txs.set(hash(1), payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }]))
    expect((await postTx(a.id, hash(1), [{ stakeKey: stakeKeyOf(A), qty: '100' }], a.writeToken)).status).toBe(201)
    const r = await callRoute(completeRoute, { method: 'POST', query: { airdrop_id: a.id }, body: {}, ip: nextIp() })
    expect(r.status).toBe(401)
    expect((await db.select().from(airdrops))[0].status).toBe('active')
  })

  it("1: another wallet's token can't record into the creator's airdrop", async () => {
    const a = await start()
    const mixed = bech32.encode('addr', bech32.toWords([0x01, ...OTHER.credential, ...CREATOR.credential]), 1023)
    chain.txs.set(hash(1), payoutTx(hash(1), mixed, TOKEN, [{ stake: A, qty: '100' }]))
    const { token: notTheCreators } = await writeTokenFor(OTHER, { tokenId: TOKEN })
    // its token is valid, but the tx isn't its own payout
    expect([401, 409, 422]).toContain((await postTx(a.id, hash(1), [{ stakeKey: stakeKeyOf(A), qty: '100' }], notTheCreators)).status)
    expect(await rows()).toBe(0)
  })

  it('2: a tx post without a token spends no chain lookups', async () => {
    const a = await start()
    await postTx(a.id, hash(1), [{ stakeKey: stakeKeyOf(A), qty: '100' }])
    expect(chain.getTxOutputs).not.toHaveBeenCalled()
  })

  it('3: recipient totals must equal the claim', async () => {
    const a = await start()
    const tx = payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }])
    tx.outputs.push({ address: baseAddressOf(A, 211), amount: [lovelace(1_200_000), token('900')] })
    chain.txs.set(hash(1), tx)
    expect((await postTx(a.id, hash(1), [{ stakeKey: stakeKeyOf(A), qty: '100' }], a.writeToken)).status).toBe(422)
    expect(await rows()).toBe(0)
  })

  it('3: on token airdrops every token output must be claimed', async () => {
    const a = await start()
    const tx = payoutTx(hash(1), FROM, TOKEN, [{ stake: A, qty: '100' }])
    tx.outputs.push({ address: WALLETS['ADDRESSES']['DEV'], amount: [lovelace(1_200_000), token('5000')] })
    chain.txs.set(hash(1), tx)
    expect((await postTx(a.id, hash(1), [{ stakeKey: stakeKeyOf(A), qty: '100' }], a.writeToken)).status).toBe(422)
    expect(await rows()).toBe(0)
  })

  it('3: mainnet only', async () => {
    const testnet = testSigner(3, 0)
    const a = await start(TOKEN, testnet)
    const toTestnet = (address: string) => {
      const bytes = bech32.fromWords(bech32.decode(address, 1023).words)
      return bech32.encode('addr_test', bech32.toWords([bytes[0] & 0xf0, ...bytes.slice(1)]), 1023)
    }
    const tx = payoutTx(hash(1), toTestnet(baseAddressOfSigner(testnet)), TOKEN, [{ stake: A, qty: '100' }])
    const recipient = bech32.encode('stake_test', bech32.toWords([0xe0, ...Array(28).fill(A)]), 1023)
    chain.txs.set(hash(1), { ...tx, outputs: tx.outputs.map((o) => ({ ...o, address: toTestnet(o.address) })) })
    expect([400, 401]).toContain((await postTx(a.id ?? 'x'.repeat(20), hash(1), [{ stakeKey: recipient, qty: '100' }], a.writeToken)).status)
    expect(await rows()).toBe(0)
  })
})
