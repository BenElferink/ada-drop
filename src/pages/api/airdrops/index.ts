import type { AirdropListResponse } from '@/@types'
import { limitParam, queryParam, readRoute } from '@/db/api'
import { listAirdrops } from '@/db/queries/airdrops'

// GET /api/airdrops?cursor=&limit=&month=YYYY-MM&q= → listed airdrops, newest first
export default readRoute<AirdropListResponse>(async (db, req, res) => {
  const page = await listAirdrops(db, {
    limit: limitParam(req, 50, 100),
    cursor: queryParam(req, 'cursor', 1024),
    month: queryParam(req, 'month', 7),
    q: queryParam(req, 'q', 200),
  })

  res.status(200).json(page)
})
