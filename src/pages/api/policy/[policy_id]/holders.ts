import type { NextApiRequest, NextApiResponse } from 'next'
import blockfrost from '@/utils/blockfrost'
import { isKupoEnabled, KupoError } from '@/utils/kupo'
import { POLICY_HOLDERS_PAGE_SIZE, POLICY_SCAN_MIN_TOKENS, POLICY_SCAN_UNAVAILABLE } from '@/constants'
import populateToken from '@/functions/backend/populateToken'
import { getPolicyHoldings, pageByStakeKey, summarizePolicyHolders } from '@/functions/backend/policyHolders'
import type { DecodedShelleyAddress } from '@/functions/backend/decodeShelleyAddress'
import { CHAIN_BUSY_MESSAGE, CHAIN_BUSY_RETRY_AFTER_SECONDS, isChainNotFoundOrInvalid, isChainRateLimited } from '@/functions/backend/chainError'
import type { PolicyHolders, TokenId } from '@/@types'

export const config = {
  maxDuration: 300,
  api: {
    responseLimit: false,
  },
}

/** Decimals come from the token route's own logic, one call per fungible token; past this, list tokens one by one. */
const MAX_FUNGIBLE_TOKENS = 25

class TooManyFungibleTokensError extends Error {}

/** Token decimals, pointer-address lookups and whether a policy is large enough to scan; remembered per instance. */
const decimalsMemo = new Map<TokenId, number>()
const scanWorthyMemo = new Map<string, boolean>()

/** One page of the policy listing tells whether it has enough tokens for a policy-wide scan to pay off. */
const isScanWorthy = async (policyId: string): Promise<boolean> => {
  const known = scanWorthyMemo.get(policyId)
  if (known !== undefined) return known
  const firstTokens = await blockfrost.assetsPolicyById(policyId, { count: POLICY_SCAN_MIN_TOKENS, page: 1 })
  const worthy = firstTokens.length >= POLICY_SCAN_MIN_TOKENS
  scanWorthyMemo.set(policyId, worthy)
  return worthy
}
const addressMemo = new Map<string, DecodedShelleyAddress>()

const lookupAddress = async (address: string): Promise<DecodedShelleyAddress> => {
  const known = addressMemo.get(address)
  if (known) return known
  const wallet = await blockfrost.addresses(address)
  const decoded = { stakeAddress: wallet.stake_address || '', isScript: wallet.script }
  addressMemo.set(address, decoded)
  return decoded
}

/**
 * Every holder of a policy, per stake key, from one Kupo `{policy}.*` scan (cached for the pages of a
 * snapshot). Replaces listing the policy and calling /token/{id} and /token/{id}/owners per token,
 * which can't finish for collections of hundreds of thousands of tokens.
 * `exclude_tokens`: comma-separated token ids to leave out (the airdrop's token blacklist).
 * `after`: the previous page's `next` (pages run in stake-key order; see pageByStakeKey).
 */
const handler = async (req: NextApiRequest, res: NextApiResponse<PolicyHolders>) => {
  // Error bodies echo the requested id as plain text: never let a browser render them as HTML.
  // res.json() sets its own JSON content type for successful responses.
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.setHeader('X-Content-Type-Options', 'nosniff')

  const { method, query } = req

  const policyId = query.policy_id?.toString().toLowerCase() || ''
  const after = query.after?.toString() || undefined
  const excludeTokens = new Set(
    (query.exclude_tokens?.toString() || '')
      .split(',')
      .map((tokenId) => tokenId.trim().toLowerCase())
      .filter((tokenId) => tokenId.startsWith(policyId))
  )

  if (!/^[0-9a-f]{56}$/.test(policyId)) return res.status(400).end('Invalid policy id')
  if (after !== undefined && !/^stake(_test)?1[0-9a-z]{1,120}$/.test(after)) return res.status(400).end('Invalid cursor')

  if (method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).end()
  }

  if (!isKupoEnabled()) return res.status(501).end(POLICY_SCAN_UNAVAILABLE)

  try {
    if (!(await isScanWorthy(policyId))) return res.status(501).end(POLICY_SCAN_UNAVAILABLE)

    const { holdings, cached } = await getPolicyHoldings(policyId)
    res.setHeader('X-Holders-Source', cached ? 'kupo-cache' : 'kupo')

    const fungible = holdings.tokens.filter(({ id, supply }) => supply > 1n && !excludeTokens.has(id))
    if (fungible.length > MAX_FUNGIBLE_TOKENS) throw new TooManyFungibleTokensError()

    for (const { id } of fungible) {
      if (!decimalsMemo.has(id)) decimalsMemo.set(id, (await populateToken(id)).tokenAmount.decimals)
    }

    const { holders, tokenCount, fungibleTokenCount, excluded } = await summarizePolicyHolders(holdings, {
      excludeTokens,
      decimals: decimalsMemo,
      lookupAddress,
    })

    return res.status(200).json({
      policyId,
      tokenCount,
      fungibleTokenCount,
      holderCount: holders.length,
      excluded,
      ...pageByStakeKey(holders, after, POLICY_HOLDERS_PAGE_SIZE),
    })
  } catch (error: any) {
    console.error(error)

    if (error instanceof TooManyFungibleTokensError) {
      return res.status(500).end(`Too many fungible tokens in policy ${policyId} to snapshot at once`)
    }

    if (error instanceof KupoError) {
      if ([413, 504].includes(error.status_code)) return res.status(500).end(`Too many holders to list for policy ${policyId}`)
      if (error.status_code === 400) return res.status(404).end(`Policy not found: ${policyId}`)
    }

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
