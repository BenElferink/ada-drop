import type { NextApiRequest, NextApiResponse } from 'next'
import blockfrost from '@/utils/blockfrost'
import { isChainNotFoundOrInvalid, isChainRateLimited, CHAIN_BUSY_RETRY_AFTER_SECONDS, CHAIN_BUSY_MESSAGE } from '@/functions/backend/chainError'
import { BLOCKFROST_RATE_LIMIT_RPS } from '@/constants/keys'
import type { BaseToken, PolicyInfo, RankedToken } from '@/@types'
import cnftTools, { type CnftToolsPolicy } from '@/utils/cnft-tools'
import { formatTokenAmountFromChain, splitTokenId } from '@/functions'
import resolveTokenRegisteredMetadata from '@/functions/backend/resolveTokenRegisteredMetadata'
import { isPolicyId } from '@/functions/backend/routeIds'
import { allowChainRead } from '@/db/readLimit'

export const config = {
  maxDuration: 300,
  api: {
    responseLimit: false,
  },
}

const handler = async (req: NextApiRequest, res: NextApiResponse<PolicyInfo>) => {
  // Error bodies echo the requested id as plain text: never let a browser render them as HTML.
  // res.json() sets its own JSON content type for successful responses.
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.setHeader('X-Content-Type-Options', 'nosniff')

  const { method, query } = req

  const policyId = query.policy_id?.toString()
  const allTokens = !!query.all_tokens && query.all_tokens == 'true'
  const withBurned = !!query.with_burned && query.with_burned == 'true'
  const withRanks = !!query.with_ranks && query.with_ranks == 'true'

  if (!policyId || !isPolicyId(policyId)) return res.status(400).end('Invalid policy id')

  try {
    switch (method) {
      case 'GET': {
        if (!(await allowChainRead(req, res, 'policy'))) return
        let rankedAssets: CnftToolsPolicy = {}

        if (withRanks) {
          const fetched = await cnftTools.getPolicyRanks(policyId)
          if (!fetched) return res.status(400).end(`Policy ID does not have ranks on cnft.tools: ${policyId}`)

          rankedAssets = fetched
        }

        const fetchedTokens = allTokens ? await blockfrost.assetsPolicyByIdAll(policyId, { batchSize: BLOCKFROST_RATE_LIMIT_RPS }) : await blockfrost.assetsPolicyById(policyId)
        const tokens = []

        for await (const item of fetchedTokens) {
          const tokenId = item.asset
          const tokenAmountOnChain = Number(item.quantity)
          let tokenAmountDecimals = 0

          const isFungible = tokenAmountOnChain > 1
          const tokenNameOnChain = splitTokenId(tokenId, policyId).tokenName
          let tokenNameTicker = ''

          if (tokenAmountOnChain > 0 || withBurned) {
            if (isFungible) {
              const { decimals, ticker } = await resolveTokenRegisteredMetadata(tokenId)

              tokenAmountDecimals = decimals
              tokenNameTicker = ticker
            }

            const token: BaseToken = {
              tokenId,
              isFungible,
              tokenAmount: {
                onChain: tokenAmountOnChain,
                decimals: tokenAmountDecimals,
                display: formatTokenAmountFromChain(tokenAmountOnChain, tokenAmountDecimals),
              },
              tokenName: {
                onChain: tokenNameOnChain,
                ticker: tokenNameTicker,
                display: '',
              },
            }

            if (withRanks) {
              const tokenName = splitTokenId(tokenId, policyId).tokenName
              const rarityRank = Number(rankedAssets[tokenName] || 0)

              ;(token as RankedToken).rarityRank = rarityRank
            }

            tokens.push(token)
          }
        }

        return res.status(200).json({
          policyId,
          tokens,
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
      return res.status(404).end(`Policy not found: ${policyId}`)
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
