import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import type { NextApiRequest, NextApiResponse } from 'next'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AirdropDetailResponse,
  AirdropListResponse,
  AirdropMonthsResponse,
  AirdropRecipientsResponse,
  ApiErrorResponse,
} from '@/@types'
import listRoute from '@/pages/api/airdrops'
import detailRoute from '@/pages/api/airdrops/[airdrop_id]'
import recipientsRoute from '@/pages/api/airdrops/[airdrop_id]/recipients'
import monthsRoute from '@/pages/api/airdrops/months'
import { READ_CACHE_CONTROL } from './api'
import { dbRateLimitWait, recordVerifiedTx } from './queries/airdropWrites'
import * as schema from './schema'
import { ALICE, BOB, CAROL, HOSKY, SEED, seed } from './seed-data'
import type { Db } from './types'

let currentDb: Db | null = null
vi.mock('@/db/client', () => ({ getDb: () => currentDb }))

let client: PGlite
let db: Db

beforeAll(async () => {
  client = new PGlite()
  const pgliteDb = drizzle({ client, schema })
  await migrate(pgliteDb, { migrationsFolder: path.resolve(__dirname, 'migrations') })
  db = pgliteDb
  await seed(db)
})

afterAll(async () => {
  await client.close()
})

beforeEach(() => {
  currentDb = db
})

type Handler = (req: NextApiRequest, res: NextApiResponse) => unknown

const call = async <T,>(handler: Handler, query: Record<string, string | string[]> = {}, method = 'GET') => {
  const headers: Record<string, string> = {}
  const out = { status: 0, body: undefined as unknown, headers }
  const res = {
    setHeader: (k: string, v: string) => ((headers[k.toLowerCase()] = v), res),
    status: (s: number) => ((out.status = s), res),
    json: (b: unknown) => ((out.body = JSON.parse(JSON.stringify(b))), res),
    end: () => res,
  }
  await handler({ method, query } as unknown as NextApiRequest, res as unknown as NextApiResponse)
  return out as typeof out & { body: T }
}

const listed = SEED.airdrops.filter((a) => a.txCount > 0)
// Expected order: newest first, ties broken by id descending
const expectedOrder = [...listed]
  .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
  .map((a) => a.id)

const listAll = async (query: Record<string, string>) => {
  const ids: string[] = []
  let cursor: string | null = null
  do {
    const r: { status: number; body: AirdropListResponse } = await call<AirdropListResponse>(listRoute, { ...query, ...(cursor ? { cursor } : {}) })
    expect(r.status).toBe(200)
    ids.push(...r.body.items.map((i) => i.id))
    cursor = r.body.nextCursor
  } while (cursor)
  return ids
}

describe('migrations', () => {
  it('apply cleanly to an empty database and create every table', async () => {
    const fresh = new PGlite()
    const freshDb = drizzle({ client: fresh, schema })
    await migrate(freshDb, { migrationsFolder: path.resolve(__dirname, 'migrations') })
    const { rows } = await fresh.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
    )
    expect(rows.map((r) => r.table_name)).toEqual(['airdrop_recipients', 'airdrop_txs', 'airdrops', 'tokens', 'write_rate_limits'])
    await fresh.close()
  })

  it('0002 keeps the code before #135 working; 0003 then drops its pending rows and keeps every listed one (#135)', async () => {
    // Apply 0000-0001, add a pending row the old way, then 0002 (as production is before 0003), then 0003.
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ada-drop-migrations-'))
    const source = path.resolve(__dirname, 'migrations')
    await cp(source, dir, { recursive: true })
    const journalPath = path.join(dir, 'meta', '_journal.json')
    const journal = JSON.parse(await readFile(journalPath, 'utf8'))
    await writeFile(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, 2) }))

    const fresh = new PGlite()
    const freshDb = drizzle({ client: fresh, schema })
    await migrate(freshDb, { migrationsFolder: dir })
    await fresh.exec(`
      INSERT INTO tokens (token_id, name) VALUES ('lovelace', 'ADA');
      INSERT INTO airdrops (id, creator_stake_key, token_id) VALUES ('p-0', 'stake1x', 'lovelace');
    `)
    await writeFile(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, 3) }))
    await migrate(freshDb, { migrationsFolder: dir })

    // The code before #135 still creates pending rows (no status given).
    await fresh.exec(`INSERT INTO airdrops (id, creator_stake_key, token_id) VALUES ('p-1', 'stake1x', 'lovelace')`)
    // The write routes create a row with its first tx in one transaction, under the same constraints.
    const owner = { id: 'n-1', creatorStakeKey: ALICE, tokenId: 'lovelace', method: 'custom' as const }
    const claim = { txHash: 'a'.repeat(64), recipients: [{ stakeKey: BOB, qty: '5' }] }
    expect(await recordVerifiedTx(freshDb, owner, claim, '5', null)).toBe('recorded')
    expect(await dbRateLimitWait(freshDb, 'b', 1)).toBe(0)

    const { rows } = await fresh.query<{ id: string; status: string; tx_count: number }>('SELECT id, status, tx_count FROM airdrops ORDER BY id')
    expect(rows).toEqual([
      { id: 'n-1', status: 'active', tx_count: 1 },
      { id: 'p-0', status: 'pending', tx_count: 0 },
      { id: 'p-1', status: 'pending', tx_count: 0 },
    ])

    // Between the deploy and 0003, a pending row made by the older code becomes active with its first tx.
    const old = { id: 'p-0', creatorStakeKey: 'stake1x', tokenId: 'lovelace', method: null }
    expect(await recordVerifiedTx(freshDb, old, { txHash: 'b'.repeat(64), recipients: [{ stakeKey: BOB, qty: '7' }] }, '7', null)).toBe('recorded')
    expect((await fresh.query('SELECT status, tx_count FROM airdrops WHERE id = $1', ['p-0'])).rows).toEqual([{ status: 'active', tx_count: 1 }])

    // 0003: pending rows go, listed and legacy rows stay, and no row can be pending again.
    await fresh.exec(`INSERT INTO airdrops (id, creator_stake_key, token_id, total_qty, status, legacy) VALUES ('l-1', 'stake1x', 'lovelace', 5, 'completed', true)`)
    await migrate(freshDb, { migrationsFolder: source })
    expect(journal.entries.map((e: { tag: string }) => e.tag).at(-1)).toBe('0003_no_pending_airdrops')
    const after = await fresh.query<{ id: string; status: string }>('SELECT id, status FROM airdrops ORDER BY id')
    expect(after.rows).toEqual([
      { id: 'l-1', status: 'completed' },
      { id: 'n-1', status: 'active' },
      { id: 'p-0', status: 'active' },
    ])
    await expect(fresh.exec(`INSERT INTO airdrops (id, creator_stake_key, token_id) VALUES ('p-2', 'stake1x', 'lovelace')`)).rejects.toThrow()
    await expect(fresh.exec(`INSERT INTO airdrops (id, creator_stake_key, token_id, status) VALUES ('p-3', 'stake1x', 'lovelace', 'pending')`)).rejects.toThrow()
    await fresh.close()
    await rm(dir, { recursive: true, force: true })
  })

  it('rejects a recipient whose airdrop_id differs from its tx', async () => {
    await expect(
      db.insert(schema.airdropRecipients).values({ txHash: SEED.txs[0].txHash, stakeKey: 'stake1x', airdropId: 'a-nov-10', qty: '1' }),
    ).rejects.toThrow()
  })

  it('rejects fractional, negative, NaN and infinite quantities', async () => {
    const base = { txHash: SEED.txs[0].txHash, airdropId: 'a-oct-05' }
    for (const qty of ['1.5', '-1', 'NaN', 'Infinity']) {
      await expect(db.insert(schema.airdropRecipients).values({ ...base, stakeKey: `stake1-${qty}`, qty }), qty).rejects.toThrow()
    }
  })

  it('rejects a non-legacy airdrop without a verified tx, and the old pending status (#135)', async () => {
    const row = { createdAt: new Date(), creatorStakeKey: ALICE, tokenId: 'lovelace' }
    await expect(db.insert(schema.airdrops).values({ ...row, id: 'x-0', status: 'pending' as never })).rejects.toThrow()
    await expect(db.insert(schema.airdrops).values({ ...row, id: 'x-1', status: 'pending' as never, txCount: 1 })).rejects.toThrow()
    await expect(db.insert(schema.airdrops).values({ ...row, id: 'x-2', status: 'completed', txCount: 0 })).rejects.toThrow()
    await expect(db.insert(schema.airdrops).values({ ...row, id: 'x-2b', status: 'active', txCount: 0 })).rejects.toThrow()
  })

  it('keeps legacy airdrops completed, with no txs or recipients counted', async () => {
    const row = { createdAt: new Date(), creatorStakeKey: ALICE, tokenId: 'lovelace', legacy: true }
    await expect(db.insert(schema.airdrops).values({ ...row, id: 'x-3', status: 'active' })).rejects.toThrow()
    await expect(db.insert(schema.airdrops).values({ ...row, id: 'x-4', status: 'completed', txCount: 1 })).rejects.toThrow()
    await expect(db.insert(schema.airdrops).values({ ...row, id: 'x-5', status: 'completed', recipientCount: 2 })).rejects.toThrow()
  })
})

describe('GET /api/airdrops', () => {
  it('returns the documented shape, newest first, listed airdrops only, with cache headers', async () => {
    const r = await call<AirdropListResponse>(listRoute)
    expect(r.status).toBe(200)
    expect(r.headers['cache-control']).toBe(READ_CACHE_CONTROL)
    expect(r.body.nextCursor).toBeNull()
    expect(r.body.items.map((i) => i.id)).toEqual(expectedOrder)
    expect(r.body.items.find((i) => i.id === 'a-oct-05')).toEqual({
      id: 'a-oct-05',
      createdAt: '2026-10-05T12:00:00.000Z',
      creatorStakeKey: ALICE,
      token: { id: HOSKY, name: 'HOSKY Token', ticker: 'HOSKY', decimals: 0, thumb: 'ipfs://QmHosky' },
      method: 'holders',
      totalQty: '123456789012345678901234567890',
      recipientCount: 1,
      txCount: 1,
      legacy: false,
    })
    expect(r.body.items.find((i) => i.id === 'a-nov-20')?.method).toBeNull()
  })

  it('pages stably: every listed airdrop exactly once, in order, for any page size', async () => {
    for (const limit of ['1', '2', '3']) {
      expect(await listAll({ limit })).toEqual(expectedOrder)
    }
  })

  it('filters by UTC month', async () => {
    expect(await listAll({ month: '2026-11', limit: '2' })).toEqual(['a-tie-2', 'a-tie-1', 'a-nov-20', 'a-nov-10'])
    expect(await listAll({ month: '2026-12' })).toEqual(['a-dec-01'])
    expect(await listAll({ month: '2025-01' })).toEqual([])
  })

  it('searches token name, ticker, token/policy id and creator stake key', async () => {
    expect(await listAll({ q: 'hosky' })).toEqual(['a-nov-20', 'a-oct-05'])
    expect(await listAll({ q: 'token' })).toEqual(['a-nov-20', 'a-oct-05'])
    expect(await listAll({ q: 'ADA' })).toEqual(['a-dec-01', 'a-tie-2', 'a-tie-1', 'a-nov-10'])
    expect(await listAll({ q: HOSKY.slice(0, 56) })).toEqual(['a-nov-20', 'a-oct-05'])
    expect(await listAll({ q: ALICE })).toEqual(['a-nov-10', 'a-oct-05'])
    expect(await listAll({ q: '%' })).toEqual([])
    expect(await listAll({ q: '_' })).toEqual([])
    expect(await listAll({ q: 'hosky', month: '2026-10' })).toEqual(['a-oct-05'])
  })

  it('rejects bad params with 400 and no caching', async () => {
    const bad: Record<string, string | string[]>[] = [{ limit: '0' }, { limit: '101' }, { limit: 'x' }, { month: '2026-13' }, { month: '9999-12' }, { month: '0099-01' }, { cursor: 'nope' },
      { cursor: Buffer.from(JSON.stringify(['1', 'a'])).toString('base64url') },
      { cursor: Buffer.from(JSON.stringify(['Dec 1', 'a'])).toString('base64url') }, { q: ['a', 'b'] }]
    for (const query of bad) {
      const r = await call<ApiErrorResponse>(listRoute, query)
      expect(r.status, JSON.stringify(query)).toBe(400)
      expect(r.body.error).toBeTruthy()
      expect(r.headers['cache-control']).toBe('no-store')
    }
  })

  it('answers 405 for other methods and 503 without a database', async () => {
    const del = await call<ApiErrorResponse>(listRoute, {}, 'DELETE')
    expect(del.status).toBe(405)
    expect(del.headers.allow).toBe('GET, POST') // POST creates an airdrop (#54)

    currentDb = null
    const r = await call<ApiErrorResponse>(listRoute)
    expect(r.status).toBe(503)
    expect(r.body).toEqual({ error: 'Database not configured' })
  })
})

describe('GET /api/airdrops/months', () => {
  it('counts listed airdrops per UTC month, newest first', async () => {
    const r = await call<AirdropMonthsResponse>(monthsRoute)
    expect(r.status).toBe(200)
    expect(r.headers['cache-control']).toBe(READ_CACHE_CONTROL)
    expect(r.body).toEqual([
      { month: '2026-12', count: 1 },
      { month: '2026-11', count: 4 },
      { month: '2026-10', count: 1 },
    ])
  })
})

describe('GET /api/airdrops/:id', () => {
  it('returns the summary and its txs, biggest payout first', async () => {
    const r = await call<AirdropDetailResponse>(detailRoute, { airdrop_id: 'a-nov-20' })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ id: 'a-nov-20', creatorStakeKey: BOB, totalQty: '600', txCount: 2, token: { id: HOSKY } })
    expect(r.body.txs).toEqual([
      { txHash: SEED.txs[2].txHash, createdAt: '2026-11-20T00:01:00.000Z', recipientCount: 2, totalQty: '400' },
      { txHash: SEED.txs[3].txHash, createdAt: '2026-11-20T00:02:00.000Z', recipientCount: 1, totalQty: '200' },
    ])
  })

  it('orders txs by amount as a number, ties by tx hash, whatever their age', async () => {
    const ID = 'a-tx-order'
    const hash = (c: string) => c.repeat(64)
    // Oldest first would be b, c, a, d, e; amounts as text would put '9' first.
    const txs = [['b', '9'], ['c', '10'], ['a', '10'], ['d', '9007199254740992'], ['e', '9007199254740993']]
    await db.insert(schema.airdrops).values({
      id: ID, createdAt: new Date('2020-01-01T00:00:00.000Z'), creatorStakeKey: ALICE, tokenId: HOSKY, method: 'custom',
      totalQty: '18014398509482014', recipientCount: txs.length, txCount: txs.length, status: 'completed',
    })
    await db.insert(schema.airdropTxs).values(
      txs.map(([c, totalQty], i) => ({ txHash: hash(c), airdropId: ID, createdAt: new Date(`2020-01-01T00:0${i}:00.000Z`), recipientCount: 1, totalQty })),
    )
    const r = await call<AirdropDetailResponse>(detailRoute, { airdrop_id: ID })
    await db.delete(schema.airdrops).where(eq(schema.airdrops.id, ID))
    expect(r.body.txs.map((t) => t.txHash)).toEqual(['e', 'd', 'a', 'c', 'b'].map(hash))
  })

  it('is 404 for unknown airdrops', async () => {
    const unknown = await call(detailRoute, { airdrop_id: 'nope' })
    expect(unknown.status).toBe(404)
    expect(unknown.headers['cache-control']).toBe('no-store')
  })
})

describe('GET /api/airdrops/:id/recipients', () => {
  type Item = AirdropRecipientsResponse['items'][number]

  // Biggest amount first (numerically, not as text), ties by tx hash then stake key.
  const bySize = (a: Item, b: Item) => {
    const d = BigInt(b.qty) - BigInt(a.qty)
    return d > BigInt(0) ? 1 : d < BigInt(0) ? -1 : a.txHash + a.stakeKey < b.txHash + b.stakeKey ? -1 : 1
  }

  const pageAll = async (query: Record<string, string>) => {
    const items: Item[] = []
    let cursor: string | null = null
    let pages = 0
    do {
      const r: { status: number; body: AirdropRecipientsResponse } = await call<AirdropRecipientsResponse>(recipientsRoute, {
        ...query,
        ...(cursor ? { cursor } : {}),
      })
      expect(r.status).toBe(200)
      items.push(...r.body.items)
      cursor = r.body.nextCursor
      pages += 1
    } while (cursor)
    return { items, pages }
  }

  const all = SEED.recipients
    .filter((r) => r.airdropId === 'a-nov-20')
    .map(({ stakeKey, txHash, qty }) => ({ stakeKey, txHash, qty }))
    .sort(bySize)

  it('pages equal amounts by tx hash then stake key', async () => {
    expect((await pageAll({ airdrop_id: 'a-nov-20', limit: '1' })).items).toEqual(all)
  })

  it('filters by tx', async () => {
    const tx = SEED.txs[2].txHash
    const r = await call<AirdropRecipientsResponse>(recipientsRoute, { airdrop_id: 'a-nov-20', tx })
    expect(r.body).toEqual({ items: all.filter((i) => i.txHash === tx), nextCursor: null })
  })

  describe('biggest amount first', () => {
    // A listed airdrop of three txs, with ties inside and across txs, amounts past 2^53,
    // and amounts whose text order differs from their numeric order ('9' < '10').
    const ID = 'a-by-size'
    const hash = (n: number) => `e${n.toString(16).padStart(63, '0')}`
    const key = (n: number) => `stake1uxsize${n.toString().padStart(43, '0')}`
    const amounts = ['10', '9', '200', '200', '200', '1', '1', '98765432109876543210', '98765432109876543210', '9007199254740993', '9007199254740992', '0', '10', '3']
    const rows: (Item & { airdropId: string })[] = amounts.map((qty, i) => ({ airdropId: ID, txHash: hash(i % 3), stakeKey: key((i * 5) % amounts.length), qty }))
    const expected = rows.map(({ stakeKey, txHash, qty }) => ({ stakeKey, txHash, qty })).sort(bySize)
    const total = (list: { qty: string }[]) => list.reduce((sum, r) => sum + BigInt(r.qty), BigInt(0)).toString()

    beforeAll(async () => {
      await db.insert(schema.airdrops).values({
        id: ID, createdAt: new Date('2020-01-01T00:00:00.000Z'), creatorStakeKey: ALICE, tokenId: HOSKY, method: 'custom',
        totalQty: total(rows), recipientCount: rows.length, txCount: 3, status: 'completed',
      })
      await db.insert(schema.airdropTxs).values([0, 1, 2].map((n) => {
        const own = rows.filter((r) => r.txHash === hash(n))
        return { txHash: hash(n), airdropId: ID, createdAt: new Date(`2020-01-01T00:0${n}:00.000Z`), recipientCount: own.length, totalQty: total(own) }
      }))
      await db.insert(schema.airdropRecipients).values(rows)
    })

    afterAll(async () => {
      await db.delete(schema.airdrops).where(eq(schema.airdrops.id, ID)) // cascades to its txs and recipients
    })

    it('returns every wallet once, biggest first, at any page size', async () => {
      expect(expected[0].qty).toBe('98765432109876543210')
      expect(expected.slice(-1)[0].qty).toBe('0')
      for (const limit of ['1', '2', '5', '13', '14', '1000']) {
        const { items, pages } = await pageAll({ airdrop_id: ID, limit })
        expect(items, `limit ${limit}`).toEqual(expected)
        expect(new Set(items.map((i) => i.txHash + i.stakeKey)).size).toBe(rows.length)
        expect(pages).toBe(Math.max(1, Math.ceil(rows.length / Number(limit))))
      }
    })

    it('orders one tx the same way across pages', async () => {
      for (const n of [0, 1, 2]) {
        const { items } = await pageAll({ airdrop_id: ID, tx: hash(n), limit: '2' })
        expect(items).toEqual(expected.filter((i) => i.txHash === hash(n)))
      }
    })

    it('rejects malformed cursors, including the old (tx hash, stake key) shape', async () => {
      const cursors = [['a', 'b'], ['-1', hash(0), key(0)], ['1.5', hash(0), key(0)], ['ten', hash(0), key(0)]]
      for (const parts of cursors) {
        const r = await call<ApiErrorResponse>(recipientsRoute, { airdrop_id: ID, cursor: Buffer.from(JSON.stringify(parts)).toString('base64url') })
        expect(r.status, JSON.stringify(parts)).toBe(400)
      }
      // A whole amount with a scale ('200.0') is still a valid position.
      const scaled = await call<AirdropRecipientsResponse>(recipientsRoute, { airdrop_id: ID, cursor: Buffer.from(JSON.stringify(['200.0', hash(0), key(0)])).toString('base64url') })
      expect(scaled.status).toBe(200)
      expect(scaled.body.items[0]).toEqual(expected[expected.findIndex((i) => i.qty === '200' && i.txHash + i.stakeKey > hash(0) + key(0))])
    })
  })

  it('is 404 for unknown airdrops, 400 for a bad limit', async () => {
    expect((await call(recipientsRoute, { airdrop_id: 'nope' })).status).toBe(404)
    expect((await call(recipientsRoute, { airdrop_id: 'a-nov-20', limit: '1001' })).status).toBe(400)
  })
})

describe('schema', () => {
  it('stores quantities beyond 2^53 exactly', async () => {
    const { rows } = await client.query<{ total: string }>("SELECT sum(qty)::text AS total FROM airdrop_recipients WHERE airdrop_id = 'a-oct-05'")
    expect(rows[0].total).toBe('123456789012345678901234567890')
  })
})

describe('legacy airdrops (summaries copied from Firestore)', () => {
  const LEGACY = { id: 'a-legacy', createdAt: new Date('2023-03-28T10:40:41.309Z'), creatorStakeKey: CAROL, tokenId: 'lovelace', method: null, totalQty: '406050696', recipientCount: 0, txCount: 0, status: 'completed' as const, legacy: true }

  beforeAll(async () => {
    await db.insert(schema.airdrops).values(LEGACY)
  })

  afterAll(async () => {
    await db.delete(schema.airdrops).where(eq(schema.airdrops.id, LEGACY.id))
  })

  it('are listed with their recorded total, flagged legacy', async () => {
    const r = await call<AirdropListResponse>(listRoute, { month: '2023-03' })
    expect(r.status).toBe(200)
    expect(r.body.items).toEqual([
      {
        id: 'a-legacy',
        createdAt: '2023-03-28T10:40:41.309Z',
        creatorStakeKey: CAROL,
        token: expect.objectContaining({ id: 'lovelace' }),
        method: null,
        totalQty: '406050696',
        recipientCount: 0,
        txCount: 0,
        legacy: true,
      },
    ])
    expect(await call<AirdropMonthsResponse>(monthsRoute)).toMatchObject({ body: expect.arrayContaining([{ month: '2023-03', count: 1 }]) })
    expect(await listAll({ q: CAROL })).toContain('a-legacy')
  })

  it('open with no txs, and an empty recipients page', async () => {
    const detail = await call<AirdropDetailResponse>(detailRoute, { airdrop_id: 'a-legacy' })
    expect(detail.status).toBe(200)
    expect(detail.body).toMatchObject({ id: 'a-legacy', legacy: true, totalQty: '406050696', txs: [] })
    const recipients = await call<AirdropRecipientsResponse>(recipientsRoute, { airdrop_id: 'a-legacy' })
    expect(recipients.status).toBe(200)
    expect(recipients.body).toEqual({ items: [], nextCursor: null })
  })
})
