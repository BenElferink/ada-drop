import type { NextApiRequest, NextApiResponse } from 'next'
import type { AirdropListResponse } from '@/@types'
import { limitParam, queryParam, readRoute } from '@/db/api'
import { checkWriteTokenRoute } from '@/db/handlers/airdropWrites'
import { listAirdrops } from '@/db/queries/airdrops'

export const config = {
  maxDuration: 300,
  api: { bodyParser: { sizeLimit: '1kb' } },
}

// GET /api/airdrops?cursor=&limit=&month=YYYY-MM&q= → listed airdrops, newest first
const list = readRoute<AirdropListResponse>(async (db, req, res) => {
  const page = await listAirdrops(db, {
    limit: limitParam(req, 50, 100),
    cursor: queryParam(req, 'cursor', 1024),
    month: queryParam(req, 'month', 7),
    q: queryParam(req, 'q', 200),
  })

  res.status(200).json(page)
})

// POST /api/airdrops → checks the creator's write token (#135); stores nothing
const handler = (req: NextApiRequest, res: NextApiResponse) => {
  if (req.method === 'POST') return checkWriteTokenRoute(req, res)
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET, POST')
    res.setHeader('Cache-Control', 'no-store')
    return res.status(405).json({ error: 'Method not allowed' })
  }
  return list(req, res)
}

export default handler
