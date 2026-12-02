import blockfrost from '@/utils/blockfrost'
import type { components } from '@blockfrost/openapi'
import cardanoTokenRegistry from '@/utils/cardano-token-registry'

interface TokenMetadata {
  ticker: string
  decimals: number
  name: string
  logo: string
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
    try {
      const ctrToken = await cardanoTokenRegistry.getTokenInformation(tokenId)

      ticker = ctrToken.ticker?.value
      decimals = ctrToken.decimals?.value
      name = name || ctrToken.name?.value
      logo = logo || ctrToken.logo?.value
    } catch (_) {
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
