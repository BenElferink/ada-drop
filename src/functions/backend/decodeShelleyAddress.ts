import { bech32 } from 'bech32'

// CIP-19 address header: high nibble = address type, low nibble = network id
const BASE_TYPES = [0b0000, 0b0001, 0b0010, 0b0011]
const ENTERPRISE_TYPES = [0b0110, 0b0111]
const PAYMENT_SCRIPT_TYPES = [0b0001, 0b0011, 0b0111]
const STAKE_SCRIPT_TYPES = [0b0010, 0b0011]

const CREDENTIAL_BYTES = 28
const BECH32_LIMIT = 1023

export interface DecodedShelleyAddress {
  /** Reward address of the stake credential, '' for enterprise addresses. */
  stakeAddress: string
  /** True when the payment credential is a script. */
  isScript: boolean
}

/**
 * Decode a base or enterprise bech32 address locally (CIP-19), without a chain lookup.
 * Returns null for anything else (pointer, Byron, reward, malformed), so the caller can fall back
 * to the chain API.
 */
export const decodeShelleyAddress = (address: string): DecodedShelleyAddress | null => {
  if (!address.startsWith('addr')) return null

  let bytes: number[]
  try {
    const { prefix, words } = bech32.decode(address, BECH32_LIMIT)
    if (prefix !== 'addr' && prefix !== 'addr_test') return null
    bytes = bech32.fromWords(words)
  } catch {
    return null
  }

  const header = bytes[0]
  const type = header >> 4
  const networkId = header & 0x0f
  const isScript = PAYMENT_SCRIPT_TYPES.includes(type)

  if (ENTERPRISE_TYPES.includes(type)) {
    if (bytes.length !== 1 + CREDENTIAL_BYTES) return null
    return { stakeAddress: '', isScript }
  }

  if (!BASE_TYPES.includes(type) || bytes.length !== 1 + 2 * CREDENTIAL_BYTES) return null

  const stakeHeader = (STAKE_SCRIPT_TYPES.includes(type) ? 0xf0 : 0xe0) | networkId
  const stakeBytes = [stakeHeader, ...bytes.slice(1 + CREDENTIAL_BYTES)]
  const stakePrefix = networkId === 1 ? 'stake' : 'stake_test'

  return {
    stakeAddress: bech32.encode(stakePrefix, bech32.toWords(stakeBytes), BECH32_LIMIT),
    isScript,
  }
}

/**
 * The network id of a Shelley-era bech32 address ('addr…' / 'addr_test…': base, pointer or
 * enterprise), from its header. Null for anything else (Byron, reward, malformed).
 */
export const shelleyAddressNetworkId = (address: string): number | null => {
  try {
    const { prefix, words } = bech32.decode(address, BECH32_LIMIT)
    if (prefix !== 'addr' && prefix !== 'addr_test') return null
    const header = bech32.fromWords(words)[0]
    if (header === undefined || header >> 4 > 0b0111) return null
    const networkId = header & 0x0f
    // The prefix and the header must agree (CIP-19).
    return (prefix === 'addr') === (networkId === 1) ? networkId : null
  } catch {
    return null
  }
}
