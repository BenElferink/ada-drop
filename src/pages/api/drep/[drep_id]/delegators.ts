import type { NextApiRequest, NextApiResponse } from 'next'
import blockfrost from '@/utils/blockfrost'
import { normalizeDrepId } from '@/functions/normalizeDrepId'
import { isChainNotFoundOrInvalid, isChainRateLimited, CHAIN_BUSY_RETRY_AFTER_SECONDS, CHAIN_BUSY_MESSAGE } from '@/functions/backend/chainError'
import type { DrepDelegators } from '@/@types'
import { allowChainRead } from '@/db/readLimit'

export const config = {
  maxDuration: 300,
  api: {
    responseLimit: false,
  },
}

/** Rows per page; the snapshot pages until it gets an empty one. */
export const DREP_DELEGATORS_PAGE_SIZE = 100

const handler = async (req: NextApiRequest, res: NextApiResponse<DrepDelegators>) => {
  // Error bodies echo the requested id as plain text: never let a browser render them as HTML.
  // res.json() sets its own JSON content type for successful responses.
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.setHeader('X-Content-Type-Options', 'nosniff')

  const { method, query } = req

  const input = query.drep_id?.toString()
  const page = Number(query.page || 1)

  if (!input) return res.status(400).end()
  if (!Number.isInteger(page) || page < 1) return res.status(400).end('Invalid page')

  const normalized = normalizeDrepId(input)
  if (!normalized.ok) return res.status(400).end(`${normalized.error} ${input}`)
  const { drepId } = normalized

  try {
    switch (method) {
      case 'GET': {
        if (!(await allowChainRead(req, res, 'drep-delegators'))) return
        // asc: a fixed order, so pages fetched side by side don't overlap or skip rows
        const delegators = await blockfrost.governance.drepsByIdDelegators(drepId, {
          count: DREP_DELEGATORS_PAGE_SIZE,
          page,
          order: 'asc',
        })

        const payload: DrepDelegators = {
          drepId,
          page,
          delegators: delegators.map((item) => ({
            stakeKey: item.address,
            delegatedLovelaces: Number(item.amount),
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
      return res.status(400).end(`${error.message} ${drepId}`)
    }

    // Rate limited even after our paced retries, or every heavy-scan slot of the chain API taken (503, this
    // listing is one of its heavy scans): tell the browser to wait and retry, not abort
    if (isChainRateLimited(error) || error?.status_code === 503) {
      res.setHeader('Retry-After', String(CHAIN_BUSY_RETRY_AFTER_SECONDS))
      return res.status(503).end(CHAIN_BUSY_MESSAGE)
    }

    return res.status(500).end()
  }
}

export default handler
