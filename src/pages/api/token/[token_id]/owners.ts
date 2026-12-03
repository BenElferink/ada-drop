import type { NextApiRequest, NextApiResponse } from 'next'
import blockfrost from '@/utils/blockfrost'
import { isChainNotFoundOrInvalid, isChainRateLimited, CHAIN_BUSY_RETRY_AFTER_SECONDS, CHAIN_BUSY_MESSAGE } from '@/functions/backend/chainError'
import type { Owner, TokenOwners } from '@/@types'
import { decodeShelleyAddress, type DecodedShelleyAddress } from '@/functions/backend/decodeShelleyAddress'

const lookupAddress = async (address: string): Promise<DecodedShelleyAddress> => {
  const wallet = await blockfrost.addresses(address)

  return {
    stakeAddress: wallet.stake_address || '',
    isScript: wallet.script,
  }
}

export const config = {
  maxDuration: 300,
  api: {
    responseLimit: false,
  },
}

const handler = async (req: NextApiRequest, res: NextApiResponse<TokenOwners>) => {
  // Error bodies echo the requested id as plain text: never let a browser render them as HTML.
  // res.json() sets its own JSON content type for successful responses.
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.setHeader('X-Content-Type-Options', 'nosniff')

  const { method, query } = req

  const tokenId = query.token_id?.toString()
  const page = Number(query.page || 1)

  if (!tokenId) return res.status(400).end()

  try {
    switch (method) {
      case 'GET': {
        const assetAddresses = await blockfrost.assetsAddresses(tokenId, {
          count: 100,
          page,
          order: 'asc',
        })

        const payload: Owner[] = []

        for await (const { address, quantity } of assetAddresses) {
          // Base/enterprise addresses carry the stake key and script flag; only look up the rest
          const decoded = decodeShelleyAddress(address)
          const { stakeAddress, isScript } = decoded || (await lookupAddress(address))

          const owner: Owner = {
            quantity: Number(quantity),
            stakeKey: stakeAddress,
            addresses: [
              {
                address,
                isScript,
              },
            ],
          }

          payload.push(owner)
        }

        return res.status(200).json({
          tokenId,
          page,
          owners: payload,
        })
      }

      default: {
        res.setHeader('Allow', 'GET')
        return res.status(405).end()
      }
    }
  } catch (error: any) {
    console.error(error)

    if (isChainNotFoundOrInvalid(error)) {
      return res.status(404).end(`Token not found: ${tokenId}`)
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
