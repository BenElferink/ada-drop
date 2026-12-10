import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import type { NextApiRequest, NextApiResponse } from 'next'
import * as schema from '../schema'
import type { Db } from '../types'

/** A migrated in-memory Postgres (PGlite) with this repo's schema. */
export const createTestDb = async (): Promise<{ db: Db; close: () => Promise<void> }> => {
  const client = new PGlite()
  const db = drizzle({ client, schema })
  await migrate(db, { migrationsFolder: path.resolve(__dirname, '../migrations') })
  return { db, close: () => client.close() }
}

type Handler = (req: NextApiRequest, res: NextApiResponse) => unknown

export interface CallResult<T = unknown> {
  status: number
  body: T
  headers: Record<string, string>
}

export interface CallInput {
  method?: string
  query?: Record<string, string | string[]>
  body?: unknown
  ip?: string
  /** Extra request headers, lower case (`host` defaults to localhost:3000). */
  headers?: Record<string, string>
}

/** Runs a Next API handler with a minimal req/res pair and returns what it answered. */
export const callRoute = async <T = unknown>(handler: Handler, { method = 'GET', query = {}, body, ip = '203.0.113.1', headers: extra = {} }: CallInput = {}) => {
  const headers: Record<string, string> = {}
  const out: CallResult = { status: 0, body: undefined, headers }
  const res = {
    setHeader: (k: string, v: string) => ((headers[k.toLowerCase()] = v), res),
    status: (s: number) => ((out.status = s), res),
    json: (b: unknown) => ((out.body = JSON.parse(JSON.stringify(b))), res),
    end: () => res,
  }
  const req = { method, query, body, headers: { host: 'localhost:3000', ...extra, 'x-forwarded-for': ip }, socket: {} }
  await handler(req as unknown as NextApiRequest, res as unknown as NextApiResponse)
  return out as CallResult<T>
}
