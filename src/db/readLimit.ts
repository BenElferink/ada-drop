import 'server-only'
import type { NextApiRequest, NextApiResponse } from 'next'
import { getDb } from './client'
import { dbRateLimitWait } from './queries/airdropWrites'
import { clientIp, ipBucket, rateLimitWait } from './writeApi'

// Per-IP limits on the GET routes that spend many chain-API calls per request (#181), so one client
// can't use up the chain API's shared quota. Counted in the `write_rate_limits` table (shared by
// every server instance); without a database configured (local development), in this instance's
// memory. A database that fails answers 503: the limit fails closed, like the write limiter.

/**
 * Requests per minute per IP. The chain API allows about 300 calls a minute for everyone, and each
 * of these requests costs one or more: a big snapshot (two requests at a time, each waiting for its
 * calls) stays under them, while one client alone can't take the whole quota.
 */
export const CHAIN_READS_PER_MINUTE = {
  wallet: 150,
  policy: 30,
  'policy-holders': 120,
  'token-owners': 120,
  'pool-delegators': 120,
  'drep-delegators': 120,
} as const

export type ChainReadRoute = keyof typeof CHAIN_READS_PER_MINUTE

/** Seconds a client waits after the limit store failed. */
export const READ_LIMIT_UNAVAILABLE_RETRY_SECONDS = 5

/**
 * Counts this request against its IP's limit for `route`. True: go on. False: it was answered
 * already, 429 over the limit or 503 when the limit can't be checked (both with Retry-After, which
 * the browser's request helper waits out).
 */
export const allowChainRead = async (req: NextApiRequest, res: NextApiResponse, route: ChainReadRoute): Promise<boolean> => {
  const limit = CHAIN_READS_PER_MINUTE[route]
  const bucket = `chain-reads:${route}:ip:${ipBucket(clientIp(req))}`
  let wait: number
  try {
    const db = getDb()
    wait = db ? await dbRateLimitWait(db, bucket, limit, { sweepIdle: true }) : rateLimitWait(bucket, limit)
  } catch (error) {
    console.error('Could not check the read rate limit:', error)
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Retry-After', String(READ_LIMIT_UNAVAILABLE_RETRY_SECONDS))
    res.status(503).end('Busy, retry shortly')
    return false
  }
  if (!wait) return true
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Retry-After', String(wait))
  res.status(429).end('Too many requests, retry shortly')
  return false
}
