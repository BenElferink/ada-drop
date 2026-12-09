import type { NextApiRequest, NextApiResponse } from 'next'
import blockfrost from '@/utils/blockfrost'
import { isChainRateLimited, CHAIN_BUSY_RETRY_AFTER_SECONDS, CHAIN_BUSY_MESSAGE } from '@/functions/backend/chainError'

/** The chain's current tip slot: payout TTLs and their expiry are judged by it, not the browser clock (#146). */
const handler = async (req: NextApiRequest, res: NextApiResponse<{ slot: number } | string>) => {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).end()
  }

  try {
    const block = await blockfrost.blocksLatest()
    if (block.slot == null) throw new Error('Latest block has no slot')
    res.setHeader('Cache-Control', 'no-store')
    return res.status(200).json({ slot: block.slot })
  } catch (error) {
    console.error(error)
    if (isChainRateLimited(error)) {
      res.setHeader('Retry-After', String(CHAIN_BUSY_RETRY_AFTER_SECONDS))
      return res.status(503).send(CHAIN_BUSY_MESSAGE)
    }
    return res.status(500).send('Could not read the chain tip')
  }
}

export default handler
