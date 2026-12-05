import type { NextApiRequest, NextApiResponse } from 'next'
import type { EpochInfo } from '@/@types'
import { currentEpoch } from '@/functions/backend/currentEpoch'

const handler = (req: NextApiRequest, res: NextApiResponse<EpochInfo>) => {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).end()
  }

  return res.status(200).json(currentEpoch())
}

export default handler
