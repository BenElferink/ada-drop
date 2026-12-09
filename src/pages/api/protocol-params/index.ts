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
    // Parameters change at most once per epoch; a short cache keeps them fresh enough.
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600')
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
