import 'server-only'
import type { NextApiRequest, NextApiResponse } from 'next'
import type { ApiErrorResponse } from '@/@types'
import { getDb, type Db } from './client'
import { BadRequestError } from './cursor'

// Public data that changes only when a payout is verified: let the CDN serve it for a minute
// and keep serving the old copy for five more while it refreshes.
export const READ_CACHE_CONTROL = 'public, s-maxage=60, stale-while-revalidate=300'

export { BadRequestError }

/** A single string query param, or undefined; repeated params are a 400. */
export const queryParam = (req: NextApiRequest, name: string, maxLength = 256): string | undefined => {
  const value = req.query[name]
  if (value === undefined || value === '') return undefined
  if (Array.isArray(value)) throw new BadRequestError(`${name} must be given once`)
  if (value.length > maxLength) throw new BadRequestError(`${name} is too long`)
  return value
}

export const limitParam = (req: NextApiRequest, fallback: number, max: number): number => {
  const raw = queryParam(req, 'limit', 10)
  if (raw === undefined) return fallback
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > max) throw new BadRequestError(`limit must be 1-${max}`)
  return Number(raw)
}

const sendError = (res: NextApiResponse, status: number, error: string) => {
  res.setHeader('Cache-Control', 'no-store')
  return res.status(status).json({ error } satisfies ApiErrorResponse)
}

export const notFound = (res: NextApiResponse) => sendError(res, 404, 'Not found')

/**
 * GET-only read route over the database: 405 for other methods, 503 without DATABASE_URL,
 * 400 for bad params, 500 otherwise. Successful answers get READ_CACHE_CONTROL.
 */
export const readRoute =
  <T>(handle: (db: Db, req: NextApiRequest, res: NextApiResponse<T | ApiErrorResponse>) => Promise<unknown>) =>
  async (req: NextApiRequest, res: NextApiResponse<T | ApiErrorResponse>) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET')
      return sendError(res, 405, 'Method not allowed')
    }

    const db = getDb()
    if (!db) return sendError(res, 503, 'Database not configured')

    try {
      res.setHeader('Cache-Control', READ_CACHE_CONTROL)
      await handle(db, req, res)
    } catch (error) {
      if (error instanceof BadRequestError) return sendError(res, 400, error.message)
      console.error(error)
      return sendError(res, 500, 'Internal error')
    }
  }
