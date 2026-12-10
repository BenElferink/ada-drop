import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as schema from '../schema'
import { airdropRecipients, airdrops, airdropTxs, tokens } from '../schema'
import type { Db } from '../types'
import { decodeDocuments, listCollection, type FsDocument, type FsValue } from './firestore-rest'
import { recordVerifiedTx } from '../queries/airdropWrites'
import { runMigration, totalChanges, transform, verify } from './index'

// ---------- fixtures ----------

const encode = (v: unknown): FsValue => {
  if (v === null || v === undefined) return { nullValue: null }
  if (typeof v === 'bigint') return { integerValue: v.toString() }
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }
  if (typeof v === 'string') return { stringValue: v }
  if (typeof v === 'boolean') return { booleanValue: v }
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encode) } }
  return { mapValue: { fields: Object.fromEntries(Object.entries(v as object).map(([k, x]) => [k, encode(x)])) } }
}

const fsDoc = (id: string, data: Record<string, unknown>): FsDocument => ({
  name: `projects/p/databases/(default)/documents/airdrops/${id}`,
  fields: encode(data).mapValue!.fields,
})

const tx = (n: number) => n.toString(16).padStart(64, '0')
const HOSKY = 'a0028f350aaabe0545fdcb56b039bfb08e4bb4d8c4d7c3c7d481c235484f534b59'
const ALICE = 'stake1alice'
const BOB = 'stake1bob'
const OLD_TOKEN = 'cafe0001' // seen only in a legacy document
const CAROL = 'stake1carol'

type R = { stakeKey: string; txHash: string; quantity: number | bigint }

const airdrop = (
  id: string,
  timestamp: number,
  recipients: R[],
  over: { tokenId?: string; onChain?: number | bigint; decimals?: number; name?: string; ticker?: string; thumb?: string } = {},
) =>
  fsDoc(id, {
    stakeKey: 'stake1creator',
    timestamp,
    tokenId: over.tokenId ?? 'lovelace',
    tokenName: { onChain: over.name ?? 'ADA', ticker: over.ticker ?? 'ADA', display: over.name ?? 'ADA' },
    tokenAmount: {
      onChain: over.onChain ?? recipients.reduce((s, r) => s + BigInt(r.quantity), 0n),
      decimals: over.decimals ?? 6,
      display: 0,
    },
    thumb: over.thumb ?? 'https://example.com/thumb.png',
    recipients,
  })

const BIG = 2n ** 60n // beyond 2^53: must survive exactly

const SOURCE: FsDocument[] = [
  // normal, two txs, a quantity beyond 2^53
  airdrop('a1', 1_700_000_000_000, [
    { stakeKey: ALICE, txHash: tx(1), quantity: BIG },
    { stakeKey: BOB, txHash: tx(1), quantity: 5 },
    { stakeKey: CAROL, txHash: tx(2), quantity: 7 },
  ]),
  // duplicate (tx, stake key) entries: same and different quantities → summed
  airdrop('a2', 1_700_000_100_000, [
    { stakeKey: ALICE, txHash: tx(3), quantity: 10 },
    { stakeKey: ALICE, txHash: tx(3), quantity: 10 },
    { stakeKey: BOB, txHash: tx(3), quantity: 3 },
    { stakeKey: BOB, txHash: tx(3), quantity: 4 },
  ], { onChain: 100 }), // recorded total differs from the sum (27)
  // double-saved copy of a1's tx(2): dropped here, so a3 is a duplicate
  airdrop('a3', 1_700_000_200_000, [{ stakeKey: CAROL, txHash: tx(2), quantity: 7 }]),
  // shares tx(3) with a2 but also has its own tx(4): keeps tx(4) only
  airdrop('a4', 1_700_000_300_000, [
    { stakeKey: ALICE, txHash: tx(3), quantity: 20 },
    { stakeKey: CAROL, txHash: tx(4), quantity: 9 },
  ], { tokenId: HOSKY, name: 'Hosky old', ticker: 'HOSKY', decimals: 0, thumb: 'ipfs://old' }),
  // no recipients → legacy, summary only; a float total is rounded
  airdrop('a5', 1_700_000_400_000, [], { onChain: 406050696.09999996 }),
  // no recipients and a zero total → skipped as a write bug (#137)
  airdrop('a6', 1_700_000_500_000, [], { onChain: 0 }),
  // invalid quantity → skipped whole
  airdrop('a7', 1_700_000_600_000, [{ stakeKey: ALICE, txHash: tx(7), quantity: 1.5 }], { onChain: 2 }),
  // latest HOSKY doc: its metadata wins; decimals disagree with a4
  airdrop('a8', 1_700_000_700_000, [{ stakeKey: BOB, txHash: tx(8), quantity: 1 }], {
    tokenId: HOSKY,
    name: 'HOSKY Token',
    ticker: 'HOSKY',
    decimals: 2,
    thumb: 'ipfs://new',
  }),
  // legacy, of a token no other document has: its token row is created
  airdrop('a9', 1_699_000_000_000, [], { onChain: BIG, tokenId: OLD_TOKEN, name: 'Old', ticker: 'OLD', decimals: 0, thumb: '' }),
]

const docs = () => decodeDocuments(SOURCE)
// a7 (invalid) and a4's tx(3) (recorded by a2 with other recipients) need an explicit accept
const ACCEPT = ['invalid', 'shared-diff'] as const

// ---------- decode / read ----------

describe('firestore-rest', () => {
  it('decodes integers exactly and keeps doubles as numbers', () => {
    const [d] = decodeDocuments([fsDoc('x', { big: BIG, f: 1.5, s: 's', arr: [1, { k: 'v' }] })])
    expect(d).toEqual({ id: 'x', data: { big: BIG, f: 1.5, s: 's', arr: [1n, { k: 'v' }] } })
  })

  it('lists every page with GET requests only', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(init?.method).toBe('GET')
      const page = new URL(url).searchParams.get('pageToken')
      return new Response(
        JSON.stringify(page ? { documents: [fsDoc('b', {})] } : { documents: [fsDoc('a', {})], nextPageToken: 'p2' }),
      )
    })
    const out = await listCollection({ projectId: 'p', apiKey: 'k', collection: 'airdrops', fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(out.map((d) => d.name.split('/').pop())).toEqual(['a', 'b'])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})

// ---------- transform ----------

describe('transform', () => {
  const plan = transform(docs())
  const r = plan.report

  it('skips only invalid documents, those whose every tx is a duplicate, and zero-total legacy ones', () => {
    expect(r.skipped.map((s) => [s.id, s.reason])).toEqual([
      ['a7', 'invalid'],
      ['a3', 'duplicate'],
      ['a6', 'zero-total'],
    ])
    expect(r.skipped.find((s) => s.id === 'a6')?.detail).toBe('write bug: no recipients and a recorded total of 0')
    expect(plan.airdrops.map((a) => a.id)).toEqual(['a9', 'a1', 'a2', 'a4', 'a5', 'a8'])
  })

  it('copies documents without recipients as legacy, summary-only airdrops', () => {
    const legacy = plan.airdrops.filter((a) => a.legacy)
    expect(legacy).toEqual([
      { id: 'a9', createdAt: new Date(1_699_000_000_000), creatorStakeKey: 'stake1creator', tokenId: OLD_TOKEN, method: null, totalQty: BIG.toString(), recipientCount: 0, txCount: 0, status: 'completed', legacy: true },
      { id: 'a5', createdAt: new Date(1_700_000_400_000), creatorStakeKey: 'stake1creator', tokenId: 'lovelace', method: null, totalQty: '406050696', recipientCount: 0, txCount: 0, status: 'completed', legacy: true },
    ])
    expect(plan.airdrops.filter((a) => !a.legacy).every((a) => a.legacy === false)).toBe(true)
    expect(plan.txs.some((t) => ['a5', 'a6', 'a9'].includes(t.airdropId))).toBe(false)
    expect(r.legacyRounded).toEqual([{ airdropId: 'a5', recorded: '406050696.09999996', migrated: '406050696' }])
    expect(r.legacyLookalikes).toEqual([])
  })

  it('skips legacy documents whose total is 0 or rounds to 0 as write bugs, and keeps their token out', () => {
    const p = transform(
      decodeDocuments([
        airdrop('z0', 1, [], { onChain: 0n, tokenId: 'cafe0002' }),
        airdrop('zf', 2, [], { onChain: 0.4, tokenId: 'cafe0002' }),
        airdrop('one', 3, [], { onChain: 0.5 }),
      ]),
    )
    expect(p.report.skipped).toEqual([
      { id: 'z0', reason: 'zero-total', detail: 'write bug: no recipients and a recorded total of 0' },
      { id: 'zf', reason: 'zero-total', detail: 'write bug: no recipients and a recorded total of 0.4' },
    ])
    expect(p.airdrops.map((a) => [a.id, a.totalQty])).toEqual([['one', '1']])
    expect(p.tokens.map((t) => t.tokenId)).toEqual(['lovelace'])
    expect(p.report.migrated).toMatchObject({ airdrops: 1, legacy: 1 })
  })

  it('reports legacy airdrops that look saved twice, and keeps both', () => {
    const twice = [airdrop('t1', 1_000_000, [], { onChain: 50n }), airdrop('t2', 1_004_000, [], { onChain: 50n }), airdrop('t3', 9_000_000, [], { onChain: 50n })]
    const p = transform(decodeDocuments(twice))
    expect(p.airdrops.map((a) => a.id)).toEqual(['t1', 't2', 't3'])
    expect(p.report.legacyLookalikes).toEqual([{ airdropId: 't2', earlier: 't1', seconds: 4, totalQty: '50' }])
  })

  it('skips a document without recipients whose total is unusable as invalid', () => {
    const p = transform(decodeDocuments([airdrop('n1', 1, [], { onChain: -5n }), fsDoc('n2', { stakeKey: 's', timestamp: 2, tokenId: 'lovelace', recipients: [] })]))
    expect(p.report.skipped).toEqual([
      { id: 'n1', reason: 'invalid', detail: 'no recipients, and tokenAmount.onChain is not a non-negative number (-5)' },
      { id: 'n2', reason: 'invalid', detail: 'no recipients, and tokenAmount.onChain is not a non-negative number (undefined)' },
    ])
    expect(p.airdrops).toEqual([])
  })

  it('sums duplicate (tx, stake key) entries and reports them', () => {
    expect(r.merged).toEqual([
      { airdropId: 'a2', txHash: tx(3), stakeKey: ALICE, entries: 2, qty: '20', sameQty: true },
      { airdropId: 'a2', txHash: tx(3), stakeKey: BOB, entries: 2, qty: '7', sameQty: false },
    ])
    expect(plan.recipients.filter((x) => x.airdropId === 'a2')).toEqual([
      { txHash: tx(3), stakeKey: ALICE, airdropId: 'a2', qty: '20' },
      { txHash: tx(3), stakeKey: BOB, airdropId: 'a2', qty: '7' },
    ])
  })

  it('keeps a shared tx in the earliest airdrop and reports the drop', () => {
    expect(r.sharedTxs).toEqual([
      { txHash: tx(2), keptIn: 'a1', droppedFrom: 'a3', entries: 1, qty: '7', sameAsKept: true },
      { txHash: tx(3), keptIn: 'a2', droppedFrom: 'a4', entries: 1, qty: '20', sameAsKept: false },
    ])
    expect(plan.txs.filter((t) => t.airdropId === 'a4').map((t) => t.txHash)).toEqual([tx(4)])
  })

  it('builds airdrop rows from the migrated recipients, exact beyond 2^53', () => {
    const a1 = plan.airdrops.find((a) => a.id === 'a1')!
    expect(a1).toMatchObject({
      createdAt: new Date(1_700_000_000_000),
      creatorStakeKey: 'stake1creator',
      tokenId: 'lovelace',
      method: null,
      totalQty: (BIG + 12n).toString(),
      recipientCount: 3,
      txCount: 2,
      status: 'completed',
    })
    expect(plan.txs.find((t) => t.txHash === tx(1))).toMatchObject({ airdropId: 'a1', recipientCount: 2, totalQty: (BIG + 5n).toString() })
    expect(r.recordedTotalGaps).toEqual([
      { airdropId: 'a2', recorded: '100', migrated: '27', kind: 'under' },
      { airdropId: 'a4', recorded: '29', migrated: '9', kind: 'under' }, // its shared tx(3) was dropped
    ])
  })

  it('takes token metadata from the latest document and reports decimals conflicts', () => {
    expect(plan.tokens).toEqual([
      { tokenId: HOSKY, name: 'HOSKY Token', ticker: 'HOSKY', decimals: 2, thumb: 'ipfs://new', updatedAt: new Date(1_700_000_700_000) },
      { tokenId: OLD_TOKEN, name: 'Old', ticker: 'OLD', decimals: 0, thumb: '', updatedAt: new Date(1_699_000_000_000) },
      { tokenId: 'lovelace', name: 'ADA', ticker: 'ADA', decimals: 6, thumb: 'https://example.com/thumb.png', updatedAt: new Date(1_700_000_500_000) },
    ])
    expect(r.decimalsConflicts).toEqual([{ tokenId: HOSKY, decimals: [0, 2] }])
    expect(r.decimalsMissing).toEqual([])
  })

  it('counts the source as read', () => {
    expect(r.source).toEqual({ docs: 9, recipientEntries: 12, txHashes: 6 })
    expect(r.migrated).toEqual({ tokens: 3, airdrops: 6, legacy: 2, txs: 5, recipients: 7 })
  })
})

// ---------- load + verify against Postgres (PGlite) ----------

describe('runMigration', () => {
  let client: PGlite
  let db: Db

  beforeEach(async () => {
    client = new PGlite()
    const d = drizzle({ client, schema })
    await migrate(d, { migrationsFolder: path.resolve(__dirname, '../migrations') })
    db = d as unknown as Db
  })

  afterEach(async () => {
    await client.close()
  })

  const count = async (t: typeof airdrops | typeof airdropTxs | typeof airdropRecipients | typeof tokens) =>
    (await db.select({ n: sql<number>`count(*)::int` }).from(t))[0].n

  it('dry run reports the changes and verification, then rolls back', async () => {
    const run = await runMigration(db, docs(), { dryRun: true, accept: ACCEPT })
    expect(run.committed).toBe(false)
    expect(run.verification).toMatchObject({ ok: true, checked: { airdrops: 6, legacy: 2, txs: 5, recipients: 7, tokens: 3 } })
    expect(run.counts.recipients).toEqual({ inserted: 7, updated: 0, deleted: 0 })
    expect(await count(airdrops)).toBe(0)
  })

  it('loads, verifies with zero diffs, and a re-run changes nothing', async () => {
    const first = await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    expect(first.committed).toBe(true)
    expect(first.verification).toEqual({
      ok: true,
      checked: { airdrops: 6, legacy: 2, txs: 5, recipients: 7, tokens: 3 },
      diffs: [],
      accepted: [
        `a4: tx ${tx(3)} dropped, but its recipients (1, total 20) differ from the copy kept in a2 (2, total 27)`,
        'a7: not migrated, invalid document: recipients[0].quantity is not a whole non-negative number (1.5)',
      ],
      warnings: [],
    })
    expect(first.counts).toEqual({
      tokens: { inserted: 3, updated: 0, deleted: 0 },
      airdrops: { inserted: 6, updated: 0, deleted: 0 },
      txs: { inserted: 5, updated: 0, deleted: 0 },
      recipients: { inserted: 7, updated: 0, deleted: 0 },
    })
    const [a1] = await db.select().from(airdrops).where(eq(airdrops.id, 'a1'))
    expect(a1.totalQty).toBe((BIG + 12n).toString())
    expect(a1.legacy).toBe(false)
    const [a5] = await db.select().from(airdrops).where(eq(airdrops.id, 'a5'))
    expect(a5).toMatchObject({ legacy: true, totalQty: '406050696', txCount: 0, recipientCount: 0, status: 'completed' })

    const second = await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    expect(totalChanges(second.counts)).toBe(0)
    expect(second.verification.ok).toBe(true)
  })

  it('picks up new Firestore writes and prunes what the source no longer has', async () => {
    await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })

    const changed = SOURCE.map((d) => {
      const id = d.name.split('/').pop()
      // a1: BOB's quantity corrected, CAROL's tx(2) removed, a new tx(9) added
      if (id === 'a1')
        return airdrop('a1', 1_700_000_000_000, [
          { stakeKey: ALICE, txHash: tx(1), quantity: BIG },
          { stakeKey: BOB, txHash: tx(1), quantity: 6 },
          { stakeKey: CAROL, txHash: tx(9), quantity: 1 },
        ])
      return d
    })
    // tx(2) no longer in a1, so the a3 copy now owns it
    const run = await runMigration(db, decodeDocuments(changed), { dryRun: false, accept: ACCEPT })
    expect(run.verification.diffs).toEqual([])
    expect(run.counts.recipients).toEqual({ inserted: 2, updated: 1, deleted: 1 })
    expect(run.counts.txs).toEqual({ inserted: 2, updated: 1, deleted: 1 })
    expect(run.counts.airdrops).toEqual({ inserted: 1, updated: 1, deleted: 0 })
    const [owner] = await db.select().from(airdropTxs).where(eq(airdropTxs.txHash, tx(2)))
    expect(owner.airdropId).toBe('a3')

    expect(totalChanges((await runMigration(db, decodeDocuments(changed), { dryRun: false, accept: ACCEPT })).counts)).toBe(0)
  })

  it('never moves a tx that Postgres holds under an airdrop from elsewhere', async () => {
    await db.insert(tokens).values({ tokenId: 'lovelace', name: 'ADA' })
    await db.insert(airdrops).values({ id: 'native', creatorStakeKey: 'x', tokenId: 'lovelace', txCount: 1, status: 'active', totalQty: '1', recipientCount: 0 })
    await db.insert(airdropTxs).values({ txHash: tx(8), airdropId: 'native', recipientCount: 0, totalQty: '0' })

    await expect(runMigration(db, docs(), { dryRun: false, accept: ACCEPT })).rejects.toThrow(/tx already stored under another airdrop/)
    expect(await count(airdropRecipients)).toBe(0) // rolled back
  })

  it('does not overwrite token metadata newer than the source', async () => {
    await db.insert(tokens).values({ tokenId: HOSKY, name: 'Synced name', decimals: 2, updatedAt: new Date(1_800_000_000_000) })
    const run = await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    expect(run.committed).toBe(true)
    expect(run.verification.warnings).toEqual([`token ${HOSKY}: Postgres holds newer metadata (2027-01-15T08:00:00.000Z) than the source; left as is`])
    const [t] = await db.select().from(tokens).where(eq(tokens.tokenId, HOSKY))
    expect(t.name).toBe('Synced name')
  })

  it('verification reports drift, and the next run repairs it', async () => {
    await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    await db.update(airdropRecipients).set({ qty: '999' }).where(eq(airdropRecipients.stakeKey, BOB))
    await db.update(airdrops).set({ recipientCount: 5 }).where(eq(airdrops.id, 'a8'))

    const v = await verify(db, docs(), transform(docs()).report, { accept: ACCEPT })
    expect(v.ok).toBe(false)
    expect(v.diffs).toEqual(
      expect.arrayContaining([
        `a1: recipient ${tx(1)}|${BOB} qty 999 ≠ source 5`,
        `a8: recipient_count 5 ≠ source 1`,
        `a8: recipient_count 5 ≠ its 1 recipient rows`,
        `a8: total_qty 1 ≠ sum of its recipient rows 999`,
      ]),
    )

    // a run repairs the drift (the airdrops' own rows are rewritten from the source)
    const repaired = await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    expect(repaired.verification.ok).toBe(true)
  })

  it('turns an airdrop legacy, or back, when its recipients disappear or appear in the source', async () => {
    await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    const emptied = decodeDocuments(SOURCE.map((d) => (d.name.endsWith('/a8') ? airdrop('a8', 1_700_000_700_000, [], { onChain: 5, tokenId: HOSKY }) : d)))
    const run = await runMigration(db, emptied, { dryRun: false, accept: ACCEPT })
    expect(run.verification.diffs).toEqual([])
    expect(run.committed).toBe(true)
    expect(run.counts.txs.deleted).toBe(1)
    const [a8] = await db.select().from(airdrops).where(eq(airdrops.id, 'a8'))
    expect(a8).toMatchObject({ legacy: true, txCount: 0, recipientCount: 0, totalQty: '5' })
    expect(totalChanges((await runMigration(db, emptied, { dryRun: false, accept: ACCEPT })).counts)).toBe(0)

    const back = await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    expect(back.verification.diffs).toEqual([])
    const [again] = await db.select().from(airdrops).where(eq(airdrops.id, 'a8'))
    expect(again).toMatchObject({ legacy: false, txCount: 1, recipientCount: 1 })
  })

  it('verifies legacy airdrops against the recorded total and flags tx rows under them', async () => {
    await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    await db.update(airdrops).set({ totalQty: '1' }).where(eq(airdrops.id, 'a5'))
    await db.insert(airdropTxs).values({ txHash: tx(50), airdropId: 'a9', recipientCount: 0, totalQty: '0' })
    const v = await verify(db, docs(), transform(docs()).report, { accept: ACCEPT })
    expect(v.diffs).toEqual(['a5: total_qty 1 ≠ source 406050696 (legacy)', 'a9: legacy, but Postgres holds 1 txs and 0 recipients for it'])
  })

  it('fails while a zero-total row copied before #137 is still in Postgres, and a re-run changes nothing once it is deleted', async () => {
    await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    // production before #137: a6 was copied as a zero-total legacy row
    await db.insert(airdrops).values({ id: 'a6', createdAt: new Date(1_700_000_500_000), creatorStakeKey: 'stake1creator', tokenId: 'lovelace', method: null, totalQty: '0', recipientCount: 0, txCount: 0, status: 'completed', legacy: true })

    const before = await verify(db, docs(), transform(docs()).report, { accept: ACCEPT })
    expect(before.diffs).toEqual(['a6: skipped (zero-total) but present in Postgres'])
    const blocked = await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    expect(blocked.committed).toBe(false)
    expect(totalChanges(blocked.counts)).toBe(0) // the loader never deletes an airdrop row
    expect(await count(airdrops)).toBe(7)

    await db.delete(airdrops).where(eq(airdrops.id, 'a6'))
    const after = await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    expect(after.verification.diffs).toEqual([])
    expect(after.committed).toBe(true)
    expect(totalChanges(after.counts)).toBe(0)
    expect(await count(airdrops)).toBe(6)
  })

  it('copies around zero-total documents end to end: floats that round to 0, and tokens only they use', async () => {
    const withZeros = decodeDocuments([
      ...SOURCE,
      airdrop('zf', 1_700_000_900_000, [], { onChain: 0.4 }),
      airdrop('zt', 1_700_000_950_000, [], { onChain: 1e-7 }),
      airdrop('zo', 1_700_000_960_000, [], { onChain: 0n, tokenId: 'cafe0003' }),
      // the latest HOSKY document is a zero-total one: its metadata still wins, as before #137
      airdrop('zh', 1_700_001_000_000, [], { onChain: 0n, tokenId: HOSKY, name: 'Hosky zero', ticker: 'HOSKY', decimals: 2, thumb: 'ipfs://zero' }),
    ])
    expect(transform(withZeros).report.skipped.filter((x) => x.reason === 'zero-total').map((x) => x.id)).toEqual(['a6', 'zf', 'zt', 'zo', 'zh'])
    const run = await runMigration(db, withZeros, { dryRun: false, accept: ACCEPT })
    expect(run.verification.diffs).toEqual([])
    expect(run.committed).toBe(true)
    expect(await db.select().from(tokens).where(eq(tokens.tokenId, 'cafe0003'))).toEqual([])
    const [hosky] = await db.select().from(tokens).where(eq(tokens.tokenId, HOSKY))
    expect(hosky).toMatchObject({ name: 'Hosky zero', thumb: 'ipfs://zero' })
    expect(totalChanges((await runMigration(db, withZeros, { dryRun: false, accept: ACCEPT })).counts)).toBe(0)
  })

  it('re-checks a zero-total skip against the source', async () => {
    await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    const report = transform(docs()).report
    const forged = { ...report, skipped: [...report.skipped, { id: 'a5', reason: 'zero-total' as const, detail: '' }, { id: 'a8', reason: 'zero-total' as const, detail: '' }] }
    const v = await verify(db, docs(), forged, { accept: ACCEPT })
    expect(v.diffs).toEqual(
      expect.arrayContaining([
        'a5: skipped (zero-total) but present in Postgres',
        'a5: skipped as a zero-total write bug, but the source records recipients or a non-zero total',
        'a8: skipped as a zero-total write bug, but the source records recipients or a non-zero total',
      ]),
    )
  })

  it('refuses to record a tx under a legacy airdrop, and stores nothing', async () => {
    await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    const claim = { txHash: tx(99), recipients: [{ stakeKey: ALICE, qty: '1' }] }
    const [legacy] = await db.select().from(airdrops).where(eq(airdrops.id, 'a5'))
    await expect(recordVerifiedTx(db, { id: 'a5', creatorStakeKey: legacy.creatorStakeKey, tokenId: legacy.tokenId, method: legacy.method }, claim, '1', null)).rejects.toThrow()
    expect(await db.select().from(airdropTxs).where(eq(airdropTxs.txHash, tx(99)))).toEqual([])
    const [a5] = await db.select().from(airdrops).where(eq(airdrops.id, 'a5'))
    expect(a5).toMatchObject({ legacy: true, txCount: 0, recipientCount: 0, totalQty: '406050696' })
  })

  it('rolls the whole run back when verification fails', async () => {
    await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    // a8 turns invalid in a later source while Postgres still holds it: an unexplained diff
    const later = SOURCE.map((d) => (d.name.endsWith('/a8') ? airdrop('a8', 1_700_000_700_000, [{ stakeKey: BOB, txHash: tx(8), quantity: 1.5 }], { onChain: 2, tokenId: HOSKY }) : d))
    const changedA1 = later.map((d) => (d.name.endsWith('/a1') ? airdrop('a1', 1_700_000_000_000, [{ stakeKey: ALICE, txHash: tx(1), quantity: 1 }]) : d))

    const run = await runMigration(db, decodeDocuments(changedA1), { dryRun: false, accept: ACCEPT })
    expect(run.committed).toBe(false)
    expect(run.verification.diffs).toEqual(['a8: skipped (invalid) but present in Postgres'])
    const [a1] = await db.select().from(airdrops).where(eq(airdrops.id, 'a1'))
    expect(a1.totalQty).toBe((BIG + 12n).toString()) // a1's change was rolled back too
  })

  it('fails on invalid documents and differing shared txs unless accepted', async () => {
    const run = await runMigration(db, docs(), { dryRun: false })
    expect(run.committed).toBe(false)
    expect(run.verification.diffs).toEqual([
      `a4: tx ${tx(3)} dropped, but its recipients (1, total 20) differ from the copy kept in a2 (2, total 27)`,
      'a7: not migrated, invalid document: recipients[0].quantity is not a whole non-negative number (1.5)',
    ])
    expect(await count(airdrops)).toBe(0)
  })

  it('re-checks every skip and drop the report claims against the source', async () => {
    await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    const report = transform(docs()).report
    const lying = {
      ...report,
      skipped: [...report.skipped, { id: 'a1', reason: 'duplicate' as const, detail: '' }],
      sharedTxs: [...report.sharedTxs, { txHash: tx(8), keptIn: 'a1', droppedFrom: 'a8', entries: 1, qty: '1', sameAsKept: true }],
    }
    const v = await verify(db, docs(), lying, { accept: ACCEPT })
    expect(v.diffs).toEqual(
      expect.arrayContaining([
        'a1: skipped (duplicate) but present in Postgres',
        'a1: skipped as duplicate, but not every tx is recorded by an earlier airdrop',
        `a8: tx ${tx(8)} dropped as kept in a1, but Postgres has no such tx there`,
      ]),
    )
  })

  it('verifies token metadata and warns about airdrops the source no longer has', async () => {
    await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    await db.update(tokens).set({ decimals: 9 }).where(eq(tokens.tokenId, 'lovelace'))
    const withoutA2 = decodeDocuments(SOURCE.filter((d) => !d.name.endsWith('/a2')))
    const v = await verify(db, withoutA2, transform(withoutA2).report, { accept: ACCEPT })
    expect(v.diffs).toContain('token lovelace: decimals 9 ≠ source 6')
    expect(v.warnings).toEqual(['1 Postgres airdrops are not in the source (deleted in Firestore, or written by the app): a2'])
  })

  it('a dry run leaves existing data untouched', async () => {
    await runMigration(db, docs(), { dryRun: false, accept: ACCEPT })
    const snapshot = async () => ({
      a: await db.select().from(airdrops).orderBy(airdrops.id),
      t: await db.select().from(airdropTxs).orderBy(airdropTxs.txHash),
      r: await db.select().from(airdropRecipients).orderBy(airdropRecipients.txHash, airdropRecipients.stakeKey),
    })
    const before = await snapshot()
    const changed = decodeDocuments(SOURCE.map((d) => (d.name.endsWith('/a1') ? airdrop('a1', 1_700_000_000_000, [{ stakeKey: ALICE, txHash: tx(9), quantity: 1 }]) : d)))
    const run = await runMigration(db, changed, { dryRun: true, accept: ACCEPT })
    expect(totalChanges(run.counts)).toBeGreaterThan(0)
    expect(await snapshot()).toEqual(before)
  })

  it('migrates a zero-total document that records recipients by their sum, and flags unparseable quantities', async () => {
    const odd = decodeDocuments([
      ...SOURCE,
      airdrop('z1', 1_700_000_800_000, [{ stakeKey: ALICE, txHash: tx(10), quantity: 4 }], { onChain: 0 }),
    ])
    const plan = transform(odd)
    expect(plan.report.recordedTotalGaps).toContainEqual({ airdropId: 'z1', recorded: '0', migrated: '4', kind: 'over' })

    const ok = await runMigration(db, odd, { dryRun: false, accept: ACCEPT })
    expect(ok.verification.diffs).toEqual([])
    expect(ok.committed).toBe(true)

    // a quantity verify can't parse (transform would skip the doc as invalid; here the report is forged to migrate it)
    const report = { ...plan.report, skipped: plan.report.skipped.filter((x) => x.id !== 'a7') }
    const v = await verify(db, odd, report, { accept: ACCEPT })
    expect(v.diffs).toContain('a7: unparseable quantity 1.5')
  })
})
