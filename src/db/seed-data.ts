import { airdropRecipients, airdrops, airdropTxs, tokens } from './schema'
import type { Db } from './types'

// Sample data for local development and the API tests. scripts/db-seed.ts seeds only localhost databases.

export const HOSKY = 'a0028f350aaabe0545fdcb56b039bfb08e4bb4d8c4d7c3c7d481c235484f534b59'
export const ALICE = 'stake1uxalice0000000000000000000000000000000000000000000'
export const BOB = 'stake1uxbob00000000000000000000000000000000000000000000'
export const CAROL = 'stake1uxcarol000000000000000000000000000000000000000000'

const tx = (n: number) => n.toString(16).padStart(64, '0')

export const SEED = {
  tokens: [
    { tokenId: 'lovelace', name: 'ADA', ticker: 'ADA', decimals: 6, thumb: '' },
    { tokenId: HOSKY, name: 'HOSKY Token', ticker: 'HOSKY', decimals: 0, thumb: 'ipfs://QmHosky' },
  ],
  // a-pending has no verified tx and must never be listed (the code before #135 made such rows).
  // a-tie-1 / a-tie-2 share a created_at with a-nov-20 to exercise the id tie-break.
  airdrops: [
    { id: 'a-oct-05', createdAt: new Date('2026-10-05T12:00:00.000Z'), creatorStakeKey: ALICE, tokenId: HOSKY, method: 'holders', totalQty: '123456789012345678901234567890', recipientCount: 1, txCount: 1, status: 'completed' },
    { id: 'a-nov-10', createdAt: new Date('2026-11-10T08:30:00.123Z'), creatorStakeKey: ALICE, tokenId: 'lovelace', method: 'delegators', totalQty: '3000000', recipientCount: 3, txCount: 1, status: 'completed' },
    { id: 'a-nov-20', createdAt: new Date('2026-11-20T00:00:00.000Z'), creatorStakeKey: BOB, tokenId: HOSKY, method: null, totalQty: '600', recipientCount: 3, txCount: 2, status: 'completed' },
    { id: 'a-tie-1', createdAt: new Date('2026-11-20T00:00:00.000Z'), creatorStakeKey: BOB, tokenId: 'lovelace', method: 'custom', totalQty: '1000000', recipientCount: 1, txCount: 1, status: 'completed' },
    { id: 'a-tie-2', createdAt: new Date('2026-11-20T00:00:00.000Z'), creatorStakeKey: CAROL, tokenId: 'lovelace', method: 'custom', totalQty: '2000000', recipientCount: 1, txCount: 1, status: 'active' },
    { id: 'a-pending', createdAt: new Date('2026-11-25T00:00:00.000Z'), creatorStakeKey: CAROL, tokenId: HOSKY, method: 'holders', totalQty: '0', recipientCount: 0, txCount: 0, status: 'pending' },
    { id: 'a-dec-01', createdAt: new Date('2026-12-01T23:59:59.999Z'), creatorStakeKey: CAROL, tokenId: 'lovelace', method: 'holders', totalQty: '5000000', recipientCount: 1, txCount: 1, status: 'completed' },
  ] satisfies (typeof airdrops.$inferInsert)[],
  txs: [
    { txHash: tx(1), airdropId: 'a-oct-05', createdAt: new Date('2026-10-05T12:01:00.000Z'), recipientCount: 1, totalQty: '123456789012345678901234567890' },
    { txHash: tx(2), airdropId: 'a-nov-10', createdAt: new Date('2026-11-10T08:31:00.000Z'), recipientCount: 3, totalQty: '3000000' },
    { txHash: tx(4), airdropId: 'a-nov-20', createdAt: new Date('2026-11-20T00:01:00.000Z'), recipientCount: 2, totalQty: '400' },
    { txHash: tx(3), airdropId: 'a-nov-20', createdAt: new Date('2026-11-20T00:02:00.000Z'), recipientCount: 1, totalQty: '200' },
    { txHash: tx(5), airdropId: 'a-tie-1', createdAt: new Date('2026-11-20T00:01:00.000Z'), recipientCount: 1, totalQty: '1000000' },
    { txHash: tx(6), airdropId: 'a-tie-2', createdAt: new Date('2026-11-20T00:01:00.000Z'), recipientCount: 1, totalQty: '2000000' },
    { txHash: tx(7), airdropId: 'a-dec-01', createdAt: new Date('2026-12-02T00:00:00.000Z'), recipientCount: 1, totalQty: '5000000' },
  ] satisfies (typeof airdropTxs.$inferInsert)[],
  recipients: [
    { txHash: tx(1), stakeKey: BOB, airdropId: 'a-oct-05', qty: '123456789012345678901234567890' },
    { txHash: tx(2), stakeKey: ALICE, airdropId: 'a-nov-10', qty: '1000000' },
    { txHash: tx(2), stakeKey: BOB, airdropId: 'a-nov-10', qty: '1000000' },
    { txHash: tx(2), stakeKey: CAROL, airdropId: 'a-nov-10', qty: '1000000' },
    { txHash: tx(4), stakeKey: ALICE, airdropId: 'a-nov-20', qty: '200' },
    { txHash: tx(4), stakeKey: CAROL, airdropId: 'a-nov-20', qty: '200' },
    { txHash: tx(3), stakeKey: BOB, airdropId: 'a-nov-20', qty: '200' },
    { txHash: tx(5), stakeKey: CAROL, airdropId: 'a-tie-1', qty: '1000000' },
    { txHash: tx(6), stakeKey: ALICE, airdropId: 'a-tie-2', qty: '2000000' },
    { txHash: tx(7), stakeKey: BOB, airdropId: 'a-dec-01', qty: '5000000' },
  ] satisfies (typeof airdropRecipients.$inferInsert)[],
}

export const seed = async (db: Db) => {
  await db.transaction(async (t) => {
    await t.insert(tokens).values(SEED.tokens)
    await t.insert(airdrops).values(SEED.airdrops)
    await t.insert(airdropTxs).values(SEED.txs)
    await t.insert(airdropRecipients).values(SEED.recipients)
  })
}
