import type { NextApiRequest, NextApiResponse } from 'next'
import blockfrost from '@/utils/blockfrost'
import { normalizeDrepId } from '@/functions/normalizeDrepId'
import { isChainNotFoundOrInvalid, isChainRateLimited, CHAIN_BUSY_RETRY_AFTER_SECONDS, CHAIN_BUSY_MESSAGE } from '@/functions/backend/chainError'
import type { DrepInfo } from '@/@types'

export const config = {
  maxDuration: 300,
  api: {
    responseLimit: false,
  },
}

/** The name is a nicety: the chain API fetches DRep metadata live from its URL, which can be slow or gone. */
const NAME_TIMEOUT_MS = 8_000

/** CIP-119 `givenName`: a plain string, or a JSON-LD `{ "@value": string }`. */
export const givenNameOf = (jsonMetadata: unknown): string => {
  const givenName = (jsonMetadata as { body?: { givenName?: unknown } } | null)?.body?.givenName
  const value = typeof givenName === 'string' ? givenName : (givenName as { '@value'?: unknown } | null)?.['@value']
  return typeof value === 'string' ? value.trim().slice(0, 80) : ''
}

const fetchName = async (drepId: string): Promise<string> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const metadata = blockfrost.governance.drepsByIdMetadata(drepId).then((m) => givenNameOf(m?.json_metadata))
    const timeout = new Promise<string>((resolve) => (timer = setTimeout(() => resolve(''), NAME_TIMEOUT_MS)))
    return await Promise.race([metadata, timeout])
  } catch {
    return ''
  } finally {
    clearTimeout(timer)
  }
}

const handler = async (req: NextApiRequest, res: NextApiResponse<DrepInfo>) => {
  // Error bodies echo the requested id as plain text: never let a browser render them as HTML.
  // res.json() sets its own JSON content type for successful responses.
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.setHeader('X-Content-Type-Options', 'nosniff')

  const { method, query } = req

  const input = query.drep_id?.toString()
  if (!input) return res.status(400).end()

  const normalized = normalizeDrepId(input)
  if (!normalized.ok) return res.status(400).end(`${normalized.error} ${input}`)
  const { drepId } = normalized

  try {
    switch (method) {
      case 'GET': {
        const [drep, name] = await Promise.all([blockfrost.governance.drepsById(drepId), fetchName(drepId)])

        const payload: DrepInfo = {
          drepId,
          name,
          active: !!drep.active,
          retired: !!drep.retired,
          expired: !!drep.expired,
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

    // Rate limited even after our paced retries: tell the browser to wait and retry, not abort
    if (isChainRateLimited(error)) {
      res.setHeader('Retry-After', String(CHAIN_BUSY_RETRY_AFTER_SECONDS))
      return res.status(503).end(CHAIN_BUSY_MESSAGE)
    }

    return res.status(500).end()
  }
}

export default handler
