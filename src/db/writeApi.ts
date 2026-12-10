import 'server-only'
import type { NextApiRequest, NextApiResponse } from 'next'
import type { AirdropWriteErrorCode, AirdropWriteErrorResponse, ApiErrorResponse } from '@/@types'
import { getDb, type Db } from './client'
import { BadRequestError } from './cursor'

/** A 4xx/5xx answer with a message the client may show. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterSeconds?: number,
    readonly code?: AirdropWriteErrorCode,
  ) {
    super(message)
  }
}

// Request bodies of the write routes stay small: a payout tx carries at most MAX_TX_RECIPIENTS claims.
export const WRITE_BODY_LIMIT = '64kb'

// Fixed one-minute windows per client IP and route, kept in this server instance's memory. Serverless
// instances don't share it, so this only slows a single client down; it is not a global quota.
const WINDOW_MS = 60_000
const hits = new Map<string, { windowStart: number; count: number }>()

export const clientIp = (req: NextApiRequest): string => {
  // Vercel sets x-forwarded-for to the client's IP (overwriting what the client sent).
  const forwarded = req.headers?.['x-forwarded-for']
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim()
  return first || req.socket?.remoteAddress || 'unknown'
}

/** An IPv4 address as is; an IPv6 address by its /64, which one client usually holds whole. */
export const ipBucket = (ip: string): string => {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip)
  if (mapped) return mapped[1]
  if (!ip.includes(':')) return ip
  const addr = ip.toLowerCase().split('%')[0]
  const [head, tail] = addr.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups = addr.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`
}

/** Seconds until the client may try again, or 0 when this request is within the limit. */
export const rateLimitWait = (key: string, limitPerMinute: number, now = Date.now()): number => {
  const entry = hits.get(key)
  if (!entry || now - entry.windowStart >= WINDOW_MS) {
    if (hits.size > 10_000) {
      for (const [k, v] of hits) if (now - v.windowStart >= WINDOW_MS) hits.delete(k)
    }
    hits.set(key, { windowStart: now, count: 1 })
    return 0
  }
  entry.count += 1
  return entry.count > limitPerMinute ? Math.ceil((entry.windowStart + WINDOW_MS - now) / 1000) : 0
}

export const resetRateLimits = () => hits.clear()

const sendError = (res: NextApiResponse, status: number, error: string, retryAfterSeconds?: number, code?: AirdropWriteErrorCode) => {
  if (retryAfterSeconds) res.setHeader('Retry-After', String(retryAfterSeconds))
  return res.status(status).json({ error, ...(code ? { code } : {}) } satisfies AirdropWriteErrorResponse)
}

/**
 * POST-only write route over the database: 405 for other methods, 429 over `limitPerMinute` per IP,
 * 503 without DATABASE_URL, 400 for bad input, HttpError's status, 500 otherwise. Never cached.
 */
export const writeRoute =
  <T>(
    name: string,
    limitPerMinute: number,
    handle: (db: Db, req: NextApiRequest, res: NextApiResponse<T | ApiErrorResponse>) => Promise<unknown>,
  ) =>
  async (req: NextApiRequest, res: NextApiResponse<T | ApiErrorResponse>) => {
    res.setHeader('Cache-Control', 'no-store')

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return sendError(res, 405, 'Method not allowed')
    }

    const wait = rateLimitWait(`${name}:${clientIp(req)}`, limitPerMinute)
    if (wait) return sendError(res, 429, 'Too many requests, retry shortly', wait)

    const db = getDb()
    // Not a passing outage: a retry can't help, so clients give up at once (see recordAirdropTx).
    if (!db) return sendError(res, 503, 'Database not configured', undefined, 'db_unavailable')

    try {
      await handle(db, req, res)
    } catch (error) {
      if (error instanceof BadRequestError) return sendError(res, 400, error.message)
      if (error instanceof HttpError) return sendError(res, error.status, error.message, error.retryAfterSeconds, error.code)
      console.error(error)
      return sendError(res, 500, 'Internal error')
    }
  }

/** The JSON object body, or a 400. */
export const jsonBody = (req: NextApiRequest): Record<string, unknown> => {
  const body = req.body
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestError('Body must be a JSON object')
  return body as Record<string, unknown>
}
