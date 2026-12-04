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
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

export const isNeonUrl = (url: string) => hostOf(url).endsWith('.neon.tech')

/** True only for a database on this machine (used to guard scripts that write sample data). */
export const isLocalUrl = (url: string) => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostOf(url))

// An idle pooled connection that drops (Neon scaling to zero, a network blip) is reported as a
// pool 'error' event; without a listener Node treats it as an uncaught exception and exits scripts.
const logPoolError = (error: Error) => console.error('Postgres pool error:', error)

const createDb = (url: string): Db => {
  // Short idle timeout: open connections would keep Neon's compute from scaling to zero.
  const poolOptions = { connectionString: url, max: 5, idleTimeoutMillis: 10_000 }

  if (isNeonUrl(url)) {
    // Neon's driver talks over WebSockets: built into Node 22+ (Vercel project runtime: 22.x).
    if (typeof WebSocket === 'undefined') throw new Error('Neon driver needs a global WebSocket (Node 22+)')
    const pool = new NeonPool(poolOptions)
    pool.on('error', logPoolError)
    return drizzleNeon({ client: pool, schema })
  }

  const pool = new PgPool(poolOptions)
  pool.on('error', logPoolError)
  return drizzlePg({ client: pool, schema })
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
