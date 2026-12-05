import type { AirdropRecipientsResponse } from '@/@types'
import { limitParam, notFound, queryParam, readRoute } from '@/db/api'
import { listAirdropRecipients } from '@/db/queries/airdrops'

// GET /api/airdrops/:id/recipients?tx=&cursor=&limit= → recipients, biggest amount first, ties by (txHash, stakeKey)
export default readRoute<AirdropRecipientsResponse>(async (db, req, res) => {
  const id = queryParam(req, 'airdrop_id')
  const page = id
    ? await listAirdropRecipients(db, id, {
        limit: limitParam(req, 100, 1000),
        cursor: queryParam(req, 'cursor', 1024),
        tx: queryParam(req, 'tx', 128),
      })
    : null
  if (!page) return notFound(res)

  res.status(200).json(page)
})
