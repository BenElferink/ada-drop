import type { AirdropMethodCode } from '@/@types'

// The write token of an airdrop's history (#135), shared by the browser and the server.
//
// Before a payout's signing, the creator's wallet signs one CIP-30 `signData` message from its
// reward (stake) address. The message names the site, the airdrop id, the stake key, the token, the
// method, a nonce and the time. The signed message *is* the write token: the server re-checks it
// on every write, and nothing is stored for it. It is short-lived (WRITE_TOKEN_TTL_MS) and only works
// for its own airdrop, stake key and token, so it can't be reused anywhere else.

/** How long a write token lasts: one payout run plus a day of recording retries. */
export const WRITE_TOKEN_TTL_MS = 24 * 60 * 60_000
/** How far ahead of the server's clock a token may be issued (the browser's clock can be off). */
export const WRITE_TOKEN_MAX_FUTURE_MS = 10 * 60_000

export interface AirdropWriteClaim {
  /** Host the proof is for (`location.host`), so a proof made for another site doesn't work here. */
  site: string
  /** The airdrop's id, picked by the browser (see newAirdropId). */
  airdropId: string
  creatorStakeKey: string
  tokenId: string
  method: AirdropMethodCode | null
  /** 16 random bytes, hex. */
  nonce: string
  /** ISO 8601 time the proof was made. */
  issuedAt: string
}

/** A CIP-30 DataSignature: COSE_Sign1 and COSE_Key, CBOR hex. */
export interface WalletDataSignature {
  signature: string
  key: string
}

export interface AirdropWriteToken extends WalletDataSignature {
  claim: AirdropWriteClaim
}

const CLAIM_FIELDS = ['site', 'airdropId', 'creatorStakeKey', 'tokenId', 'method', 'nonce', 'issuedAt'] as const

/** The text the wallet shows and signs. The server rebuilds it from the claim, byte for byte. */
export const airdropWriteMessage = (c: AirdropWriteClaim): string =>
  [
    'ADA Drop: confirm you are creating this airdrop, so its history can be saved.',
    'This signature cannot move funds.',
    '',
    'action: record-airdrop',
    `site: ${c.site}`,
    `airdrop: ${c.airdropId}`,
    `stake: ${c.creatorStakeKey}`,
    `token: ${c.tokenId}`,
    `method: ${c.method ?? 'none'}`,
    `nonce: ${c.nonce}`,
    `issued: ${c.issuedAt}`,
  ].join('\n')

const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

/** Hex of the message's UTF-8 bytes: the `payload` argument of CIP-30 `signData`. */
export const airdropWriteMessageHex = (c: AirdropWriteClaim): string => toHex(new TextEncoder().encode(airdropWriteMessage(c)))

const randomHex = (bytes: number) => toHex(crypto.getRandomValues(new Uint8Array(bytes)))

/** A new airdrop id: 20 URL-safe characters, like the server's and the Firestore ones (#53). */
export const newAirdropId = (): string => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  return Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => alphabet[b & 63]).join('')
}

/** The claim for a new proof, issued now with a fresh nonce. */
export const newAirdropWriteClaim = (input: Omit<AirdropWriteClaim, 'nonce' | 'issuedAt'>, now = Date.now()): AirdropWriteClaim => ({
  ...input,
  nonce: randomHex(16),
  issuedAt: new Date(now).toISOString(),
})

// base64url of ASCII JSON (every field is ASCII; the server rejects anything else).
const toBase64Url = (text: string) => btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromBase64Url = (text: string) => atob(text.replace(/-/g, '+').replace(/_/g, '/'))

export const encodeAirdropWriteToken = (token: AirdropWriteToken): string =>
  toBase64Url(JSON.stringify({ claim: Object.fromEntries(CLAIM_FIELDS.map((k) => [k, token.claim[k]])), signature: token.signature, key: token.key }))

/** The token's parts, or null if it isn't one. Shapes only: the server checks the values. */
export const decodeAirdropWriteToken = (raw: string): AirdropWriteToken | null => {
  try {
    if (!/^[A-Za-z0-9_-]{1,8192}$/.test(raw)) return null
    const parsed = JSON.parse(fromBase64Url(raw)) as Record<string, unknown>
    const claim = parsed?.claim as Record<string, unknown> | undefined
    if (!claim || typeof claim !== 'object') return null
    if (typeof parsed.signature !== 'string' || typeof parsed.key !== 'string') return null
    for (const k of CLAIM_FIELDS) {
      if (k === 'method' ? claim[k] !== null && typeof claim[k] !== 'string' : typeof claim[k] !== 'string') return null
    }
    return { claim: claim as unknown as AirdropWriteClaim, signature: parsed.signature, key: parsed.key }
  } catch {
    return null
  }
}

/** When a token made at `issuedAt` stops working (ms since epoch), or NaN for a bad time. */
export const airdropWriteTokenExpiry = (claim: Pick<AirdropWriteClaim, 'issuedAt'>): number => Date.parse(claim.issuedAt) + WRITE_TOKEN_TTL_MS

/**
 * Asks the creator's wallet to sign the proof (CIP-30 `signData` from its reward address) and
 * returns the write token. Throws if the wallet declines or fails.
 */
export const makeAirdropWriteToken = async (
  input: Omit<AirdropWriteClaim, 'nonce' | 'issuedAt'>,
  signData: (payloadHex: string) => Promise<WalletDataSignature>,
  now = Date.now(),
): Promise<string> => {
  const claim = newAirdropWriteClaim(input, now)
  const { signature, key } = await signData(airdropWriteMessageHex(claim))
  return encodeAirdropWriteToken({ claim, signature, key })
}
