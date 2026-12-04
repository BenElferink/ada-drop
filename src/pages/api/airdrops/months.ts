import type { AirdropMonthsResponse } from '@/@types'
import { readRoute } from '@/db/api'
import { listAirdropMonths } from '@/db/queries/airdrops'

// GET /api/airdrops/months → [{ month: 'YYYY-MM', count }], newest first (UTC months)
export default readRoute<AirdropMonthsResponse>(async (db, _req, res) => {
  res.status(200).json(await listAirdropMonths(db))
})
