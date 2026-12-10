import axios from 'axios'

interface FetchedTokenMetadataValueObject {
  value: any
  sequenceNumber: number
  signatures: {
    publicKey: string
    signature: string
  }[]
}

interface FetchedTokenMetadata {
  subject: string // policyId + toHex(assetOnChainName)
  policy: string
  url?: FetchedTokenMetadataValueObject
  decimals?: FetchedTokenMetadataValueObject
  ticker?: FetchedTokenMetadataValueObject
  name?: FetchedTokenMetadataValueObject
  logo?: FetchedTokenMetadataValueObject
  description?: FetchedTokenMetadataValueObject
}

/** A token id: a 56-character hex policy id and a hex asset name of up to 32 bytes. */
const TOKEN_ID = /^[0-9a-f]{56}(?:[0-9a-f]{2}){0,32}$/i

class CardanoTokenRegistry {
  /**
   * The registry entry for a token, or a rejection with the request's error (a 404 when it has none). The routes
   * check ids before they get here; checking again keeps the request on the registry's /metadata/ path whoever
   * calls it.
   */
  getTokenInformation = async (assetId: string): Promise<FetchedTokenMetadata> => {
    if (!TOKEN_ID.test(assetId)) throw new TypeError(`Not a Cardano token id: ${assetId}`)

    const { data } = await axios.get<FetchedTokenMetadata>(`https://tokens.cardano.org/metadata/${encodeURIComponent(assetId)}`, {
      headers: {
        Accept: 'application/json',
      },
    })

    return data
  }
}

const cardanoTokenRegistry = new CardanoTokenRegistry()

export default cardanoTokenRegistry
