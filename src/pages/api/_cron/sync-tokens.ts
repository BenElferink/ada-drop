import { createHash, timingSafeEqual } from 'node:crypto'
import type { NextApiRequest, NextApiResponse } from 'next'
import { getDb } from '@/db/client'
import { syncTokens } from '@/functions/backend/syncTokens'

export const config = {
  maxDuration: 300,
  api: {
    responseLimit: false,
  },
}

const digest = (value: string) => createHash('sha256').update(value).digest()

// Vercel sends `Authorization: Bearer $CRON_SECRET` with cron requests. Unset secret: nobody gets in.
const isAuthorized = (header: string | undefined) => {
  const secret = process.env.CRON_SECRET
  if (!secret || !header) return false

  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`))
}

const handler = async (req: NextApiRequest, res: NextApiResponse) => {
  // Vercel cron jobs call with GET
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).end()
  }

  res.setHeader('Cache-Control', 'no-store')
  if (!isAuthorized(req.headers.authorization)) return res.status(401).end()

  const db = getDb()
  if (!db) return res.status(503).json({ error: 'Database not configured' })

  try {
    const result = await syncTokens(db)
    // a non-2xx makes a partly failed run show up in the cron logs
    return res.status(result.failed.length ? 500 : 200).json(result)
  } catch (error) {
    console.error(error)
    return res.status(500).end()
  }
}

export default handler
