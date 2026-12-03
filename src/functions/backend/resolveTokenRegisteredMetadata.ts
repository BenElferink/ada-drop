import blockfrost from '@/utils/blockfrost'
import { sleep } from '@/functions/sleep'
import type { components } from '@blockfrost/openapi'
import cardanoTokenRegistry from '@/utils/cardano-token-registry'

interface TokenMetadata {
  ticker: string
  decimals: number
  name: string
  logo: string
}

type RegistryToken = Awaited<ReturnType<typeof cardanoTokenRegistry.getTokenInformation>>

const REGISTRY_ATTEMPTS = 3

/**
 * The token's Cardano token registry entry, or null when the registry has none (404).
 * Any other failure is retried, then thrown: treating it as "unregistered" would turn the
 * token's decimals into 0 and mis-scale every payout amount.
 */
const fetchRegistryToken = async (tokenId: string): Promise<RegistryToken | null> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await cardanoTokenRegistry.getTokenInformation(tokenId)
    } catch (error) {
      if ((error as { response?: { status?: number } })?.response?.status === 404) return null
      if (attempt >= REGISTRY_ATTEMPTS) throw error
      await sleep(1_000 * attempt)
    }
  }
}

/**
 * Off-chain (token registry) metadata for a token. Uses the registry fields the chain API already
 * returned when complete; otherwise asks the Cardano token registry directly, since Blockfrost-compatible
 * APIs (e.g. Demeter/Dolos) may serve `metadata` as null when their own registry lookup fails.
 */
const resolveTokenRegisteredMetadata = async (tokenId: string, metadata?: components['schemas']['asset']['metadata']): Promise<TokenMetadata> => {
  let ticker: TokenMetadata['ticker'] | null | undefined = null
  let decimals: TokenMetadata['decimals'] | null | undefined = null
  let name: TokenMetadata['name'] | null | undefined = metadata?.name
  let logo: TokenMetadata['logo'] | null | undefined = metadata?.logo

  if (metadata && metadata.ticker != null) ticker = metadata.ticker
  if (metadata && metadata.decimals != null) decimals = metadata.decimals

  if (ticker == null || decimals == null) {
    const ctrToken = await fetchRegistryToken(tokenId)

    if (ctrToken) {
      ticker = ctrToken.ticker?.value
      decimals = ctrToken.decimals?.value
      name = name || ctrToken.name?.value
      logo = logo || ctrToken.logo?.value
    } else {
      // Not in the registry: whatever the chain API knows (e.g. on-chain decimals), else none
      const bfToken = await blockfrost.assetsById(tokenId)

      ticker = bfToken?.metadata?.ticker
      decimals = bfToken?.metadata?.decimals
      name = name || bfToken?.metadata?.name
      logo = logo || bfToken?.metadata?.logo
    }
  }

  return {
    ticker: ticker || '',
    decimals: decimals || 0,
    name: name || '',
    logo: logo || '',
  }
}

export default resolveTokenRegisteredMetadata
