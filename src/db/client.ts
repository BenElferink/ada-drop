import 'server-only'
import { Pool as NeonPool } from '@neondatabase/serverless'
import { drizzle as drizzleNeon } from 'drizzle-orm/neon-serverless'
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres'
import { Pool as PgPool } from 'pg'
import type { Db } from './types'
import * as schema from './schema'

export type { Db } from './types'

// Neon (production / Preview) goes through Neon's serverless driver; any other Postgres URL
// (a local server, CI) through node-postgres. Both expose the same Drizzle API, transactions included.
export const isNeonUrl = (url: string) => {
  try {
    return new URL(url).hostname.endsWith('.neon.tech')
  } catch {
    return false
  }
}

const createDb = (url: string): Db => {
  // Short idle timeout: open connections would keep Neon's compute from scaling to zero.
  const poolOptions = { connectionString: url, max: 5, idleTimeoutMillis: 10_000 }

  if (isNeonUrl(url)) return drizzleNeon({ client: new NeonPool(poolOptions), schema })
  return drizzlePg({ client: new PgPool(poolOptions), schema })
}

// One pool per server instance, reused across requests (and across dev hot reloads).
const globalForDb = globalThis as typeof globalThis & { __adaDropDb?: { url: string; db: Db } }

/** The database, or `null` when `DATABASE_URL` is not set (routes answer 503). */
export const getDb = (): Db | null => {
  const url = process.env.DATABASE_URL
  if (!url) return null

  if (globalForDb.__adaDropDb?.url !== url) globalForDb.__adaDropDb = { url, db: createDb(url) }
  return globalForDb.__adaDropDb.db
}
