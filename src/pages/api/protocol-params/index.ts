import type { NextApiRequest, NextApiResponse } from 'next'
import blockfrost from '@/utils/blockfrost'
import { isChainRateLimited, CHAIN_BUSY_RETRY_AFTER_SECONDS, CHAIN_BUSY_MESSAGE } from '@/functions/backend/chainError'
import { toProtocolParamsResponse, type ProtocolParamsResponse } from '@/functions/payout/protocolParams'

/** Current protocol parameters the payout planner sizes and prices TXs with (#146). */
const handler = async (req: NextApiRequest, res: NextApiResponse<ProtocolParamsResponse | string>) => {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).end()
  }

  try {
    const params = await blockfrost.epochsLatestParameters()
    // Never cached: right after an epoch boundary, old parameters can price a TX below the new
    // minimum fee and the node rejects it. One read per plan is cheap.
    res.setHeader('Cache-Control', 'no-store')
    return res.status(200).json(toProtocolParamsResponse(params))
  } catch (error) {
    console.error(error)
    if (isChainRateLimited(error)) {
      res.setHeader('Retry-After', String(CHAIN_BUSY_RETRY_AFTER_SECONDS))
      return res.status(503).send(CHAIN_BUSY_MESSAGE)
    }
    return res.status(500).send('Could not read the protocol parameters')
  }
}

export default handler
