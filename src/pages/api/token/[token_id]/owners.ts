import type { NextApiRequest, NextApiResponse } from 'next'
import blockfrost from '@/utils/blockfrost'
import { isChainNotFoundOrInvalid, isChainRateLimited, CHAIN_BUSY_RETRY_AFTER_SECONDS, CHAIN_BUSY_MESSAGE } from '@/functions/backend/chainError'
import type { Owner, TokenOwners } from '@/@types'
import { decodeShelleyAddress, type DecodedShelleyAddress } from '@/functions/backend/decodeShelleyAddress'
import { getAssetHolders, kupoAsset, type AssetHolder } from '@/functions/backend/assetHolders'
import { isKupoEnabled, KupoError } from '@/utils/kupo'
import { isTokenId } from '@/functions/backend/routeIds'
import { allowChainRead } from '@/db/readLimit'

/** Holders per page; the browser stops paging at the first page with fewer. */
const OWNERS_PAGE_SIZE = 100

/**
 * One page of a token's holders, in the same order from either source.
 * With a Kupo key, a single Kupo scan per token serves every page (cached per instance), instead of
 * one slow `/assets/{asset}/addresses` call per page. A token always uses the same source, so the
 * pages of one snapshot never mix sources.
 */
const listHolders = async (tokenId: string, page: number, res: NextApiResponse): Promise<AssetHolder[]> => {
  if (isKupoEnabled() && kupoAsset(tokenId)) {
    const { holders, cached } = await getAssetHolders(tokenId)
    res.setHeader('X-Holders-Source', cached ? 'kupo-cache' : 'kupo')
    return holders.slice((page - 1) * OWNERS_PAGE_SIZE, page * OWNERS_PAGE_SIZE)
  }

  res.setHeader('X-Holders-Source', 'blockfrost')
  return blockfrost.assetsAddresses(tokenId, {
    count: OWNERS_PAGE_SIZE,
    page,
    order: 'asc',
  })
}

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

  if (!tokenId || !isTokenId(tokenId)) return res.status(400).end('Invalid token id')
  if (!Number.isInteger(page) || page < 1) return res.status(400).end('Invalid page')

  try {
    switch (method) {
      case 'GET': {
        if (!(await allowChainRead(req, res, 'token-owners'))) return
        const assetAddresses = await listHolders(tokenId, page, res)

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

    // Kupo couldn't scan every holder in time (or the list is too large to hold)
    if (error instanceof KupoError && [413, 504].includes(error.status_code)) {
      return res.status(500).end(`Too many holders to list for token ${tokenId}`)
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
