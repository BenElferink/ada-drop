import type { NextApiRequest, NextApiResponse } from 'next'
import blockfrost from '@/utils/blockfrost'
import { isChainNotFoundOrInvalid, isChainRateLimited, CHAIN_BUSY_RETRY_AFTER_SECONDS, CHAIN_BUSY_MESSAGE } from '@/functions/backend/chainError'
import type { PoolDelegators } from '@/@types'
import { isPoolId } from '@/functions/backend/routeIds'
import { allowChainRead } from '@/db/readLimit'

export const config = {
  maxDuration: 300,
  api: {
    responseLimit: false,
  },
}

const handler = async (req: NextApiRequest, res: NextApiResponse<PoolDelegators>) => {
  // Error bodies echo the requested id as plain text: never let a browser render them as HTML.
  // res.json() sets its own JSON content type for successful responses.
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.setHeader('X-Content-Type-Options', 'nosniff')

  const { method, query } = req

  const poolId = query.pool_id?.toString()
  const page = Number(query.page || 1)

  if (!poolId) return res.status(400).end()
  if (!Number.isInteger(page) || page < 1) return res.status(400).end('Invalid page')
  if (!isPoolId(poolId)) return res.status(400).end(`Please use a BECH 32 stake pool ID (starts with "pool1"...) ${poolId}`)

  try {
    switch (method) {
      case 'GET': {
        if (!(await allowChainRead(req, res, 'pool-delegators'))) return
        const delegators = await blockfrost.poolsByIdDelegators(poolId, {
          count: 100,
          page,
          order: 'asc',
        })

        const payload: PoolDelegators = {
          poolId,
          page,
          delegators: delegators.map((item) => ({
            stakeKey: item.address,
            delegatedLovelaces: Number(item.live_stake),
          })),
        }

        return res.status(200).json(payload)
      }

      default: {
        res.setHeader('Allow', 'GET')
        return res.status(405).end()
      }
    }
  } catch (error: any) {
    console.error(error)

    if (isChainNotFoundOrInvalid(error)) {
      return res.status(400).end(`${error.message} ${poolId}`)
    }

    // Rate limited even after our paced retries: tell the browser to wait and retry, not abort
    if (isChainRateLimited(error)) {
      res.setHeader('Retry-After', String(CHAIN_BUSY_RETRY_AFTER_SECONDS))
      return res.status(503).end(CHAIN_BUSY_MESSAGE)
    }

    return res.status(500).end()
  }
}

export default handler
