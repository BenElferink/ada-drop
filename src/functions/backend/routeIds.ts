import { bech32 } from 'bech32'

// The id formats the GET routes take from their URL (#181). Each is checked before it goes into a
// chain-API path, so a route only ever asks the chain API about the thing it is named for.

const decodeBech32 = (value: string): { prefix: string; bytes: number[] } | null => {
  try {
    const { prefix, words } = bech32.decode(value, 1000)
    return { prefix, bytes: bech32.fromWords(words) }
  } catch {
    return null
  }
}

/** A bech32 string in lower case with this prefix whose payload is `length` bytes (any length if omitted). */
const isBech32 = (value: string, prefix: string, length?: number): boolean => {
  if (value !== value.toLowerCase()) return false
  const decoded = decodeBech32(value)
  return !!decoded && decoded.prefix === prefix && (length === undefined || decoded.bytes.length === length)
}

/** A transaction hash: 64 hex characters. */
export const isTxHash = (value: string): boolean => /^[0-9a-f]{64}$/i.test(value)

/** A policy id: 56 hex characters. */
export const isPolicyId = (value: string): boolean => /^[0-9a-f]{56}$/i.test(value)

/** A token id: a policy id and a hex asset name of up to 32 bytes. */
export const isTokenId = (value: string): boolean => /^[0-9a-f]{56}(?:[0-9a-f]{2}){0,32}$/i.test(value)

/** A token as the token route takes it: `lovelace` or a token id. */
export const isTokenRouteId = (value: string): boolean => value === 'lovelace' || isTokenId(value)

/** A stake pool id in its bech32 form (`pool1…`, a 28-byte hash). */
export const isPoolId = (value: string): boolean => isBech32(value, 'pool', 28)

/** An ADA Handle (`$name`, or a sub-handle `$sub@name`); each part starts with a letter or digit, so never `.` or `..`. */
export const isAdaHandle = (value: string): boolean => /^\$[a-z0-9][a-z0-9_.-]{0,27}(?:@[a-z0-9][a-z0-9_.-]{0,27})?$/i.test(value)

/** A mainnet stake address (`stake1…`, 29 bytes). */
export const isMainnetStakeAddress = (value: string): boolean => isBech32(value, 'stake', 29)

/** A mainnet address (`addr1…`). */
export const isMainnetAddress = (value: string): boolean => isBech32(value, 'addr')

/** Raw address bytes in hex, as CIP-30 wallets return them (at most a pointer address's length). */
export const isAddressHex = (value: string): boolean => /^(?:[0-9a-f]{2}){29,120}$/i.test(value)

/** Any form the wallet route resolves: a stake address, an address, an ADA Handle, or address bytes in hex. */
export const isWalletId = (value: string): boolean =>
  isMainnetStakeAddress(value) || isMainnetAddress(value) || isAdaHandle(value) || isAddressHex(value)
