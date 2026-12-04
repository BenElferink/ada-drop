import type { NewToken } from '@/db/schema'
import populateToken from './populateToken'

/**
 * The `tokens` row for a token, read from the chain (never from the client).
 * Name, ticker and decimals follow what the payout step shows; the thumb is the token's image.
 */
export const airdropTokenRow = async (tokenId: string): Promise<NewToken> => {
  const { tokenName, tokenAmount, image } = await populateToken(tokenId)

  return {
    tokenId,
    name: tokenName.display || tokenName.onChain || tokenId,
    ticker: tokenName.ticker || '',
    decimals: tokenAmount.decimals || 0,
    thumb: image.ipfs || image.url || '',
  }
}
