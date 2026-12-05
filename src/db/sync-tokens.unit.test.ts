import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import type { NextApiRequest, NextApiResponse } from 'next'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import route from '@/pages/api/_cron/sync-tokens'
import * as schema from './schema'
import type { Db } from './types'

let currentDb: Db | null = null
vi.mock('@/db/client', () => ({ getDb: () => currentDb }))
const airdropTokenRow = vi.hoisted(() => vi.fn())
vi.mock('@/functions/backend/airdropTokenRow', () => ({ airdropTokenRow }))

let client: PGlite
let db: Db

beforeAll(async () => {
  client = new PGlite()
  const pgliteDb = drizzle({ client, schema })
  await migrate(pgliteDb, { migrationsFolder: path.resolve(__dirname, 'migrations') })
  db = pgliteDb
})

afterAll(async () => {
  await client.close()
})

const old = { name: 'Old', ticker: 'OLD', decimals: 6, thumb: 'ipfs://old', updatedAt: new Date(0) }

beforeEach(async () => {
  currentDb = db
  process.env.CRON_SECRET = 'test-secret'
  airdropTokenRow.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await db.delete(schema.tokens)
  await db.insert(schema.tokens).values([
    { tokenId: 'aa', ...old },
    { tokenId: 'bb', ...old },
  ])
})

afterEach(() => {
  delete process.env.CRON_SECRET
})

const call = async (authorization?: string, method = 'GET') => {
  const out = { status: 0, body: undefined as unknown }
  const res = {
    setHeader: () => res,
    status: (s: number) => ((out.status = s), res),
    json: (b: unknown) => ((out.body = b), res),
    end: () => res,
  }
  await route({ method, headers: { authorization } } as unknown as NextApiRequest, res as unknown as NextApiResponse)
  return out
}

const row = async (tokenId: string) => (await db.select().from(schema.tokens).where(eq(schema.tokens.tokenId, tokenId)))[0]

describe('GET /api/_cron/sync-tokens', () => {
  it.each([undefined, '', 'test-secret', 'Bearer wrong', 'Bearer test-secret2'])('rejects authorization %j', async (header) => {
    expect((await call(header)).status).toBe(401)
    expect(airdropTokenRow).not.toHaveBeenCalled()
  })

  it.each([undefined, ''])('fails closed when CRON_SECRET is %j', async (secret) => {
    if (secret === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = secret

    for (const header of [undefined, 'Bearer ', 'Bearer undefined']) expect((await call(header)).status).toBe(401)
    expect(airdropTokenRow).not.toHaveBeenCalled()
  })

  it('answers 405 to other methods and 503 without a database', async () => {
    expect((await call('Bearer test-secret', 'POST')).status).toBe(405)
    currentDb = null
    expect((await call('Bearer test-secret')).status).toBe(503)
  })

  it('refreshes every token row', async () => {
    airdropTokenRow.mockImplementation(async (tokenId: string) => ({ tokenId, name: 'New', ticker: 'NEW', decimals: 2, thumb: 'ipfs://new' }))

    expect(await call('Bearer test-secret')).toEqual({ status: 200, body: { updated: 2, failed: [] } })
    expect(await row('aa')).toMatchObject({ name: 'New', ticker: 'NEW', decimals: 2, thumb: 'ipfs://new' })
    expect((await row('bb')).updatedAt.getTime()).toBeGreaterThan(0)
  })

  it('keeps stored values the lookup came back without, and carries on past a failing token', async () => {
    airdropTokenRow.mockImplementation(async (tokenId: string) => {
      if (tokenId === 'aa') throw new Error('registry down')
      return { tokenId, name: tokenId, ticker: '', decimals: 0, thumb: '' }
    })

    expect(await call('Bearer test-secret')).toEqual({ status: 500, body: { updated: 1, failed: ['aa'] } })
    expect(await row('aa')).toMatchObject(old)
    expect(await row('bb')).toMatchObject({ name: 'Old', ticker: 'OLD', decimals: 6, thumb: 'ipfs://old' })
  })
})
