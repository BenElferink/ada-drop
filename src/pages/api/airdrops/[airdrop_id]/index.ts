import type { AirdropDetailResponse } from '@/@types'
import { notFound, queryParam, readRoute } from '@/db/api'
import { getAirdrop } from '@/db/queries/airdrops'

// GET /api/airdrops/:id → airdrop summary + txs[] (oldest first)
export default readRoute<AirdropDetailResponse>(async (db, req, res) => {
  const id = queryParam(req, 'airdrop_id')
  const airdrop = id ? await getAirdrop(db, id) : null
  if (!airdrop) return notFound(res)

  res.status(200).json(airdrop)
})
