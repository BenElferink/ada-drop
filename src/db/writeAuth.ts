import 'server-only'
import type { NextApiRequest } from 'next'
import { bech32 } from 'bech32'
import { SignData } from '@evolution-sdk/evolution/cose'
import {
  airdropWriteMessage,
  airdropWriteTokenExpiry,
  decodeAirdropWriteToken,
  WRITE_TOKEN_MAX_FUTURE_MS,
  type AirdropWriteClaim,
} from '@/functions/airdropWriteProof'
import { isMainnetStakeKey } from './queries/airdropWrites'
import { HttpError } from './writeApi'

// Server side of the airdrop write token (#135, see src/functions/airdropWriteProof.ts). Pure CPU:
// it runs before any database read or chain lookup, so an unauthenticated write costs nothing.

const NONCE_RE = /^[0-9a-f]{32}$/
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const SITE_RE = /^(?:[a-z0-9.-]{1,253}|\[[0-9a-f:.]{2,45}\])(?::\d{1,5})?$/
const HEX_RE = /^(?:[0-9a-f]{2})+$/i
/** CBOR tag 18 (COSE_Sign1) in front of the 4-item array: some wallets send it, others don't. */
const COSE_SIGN1_TAG = 'd2'

export interface VerifiedWriteClaim extends AirdropWriteClaim {
  expiresAt: number
}

/** 401 for every auth failure: the message says what to fix, never more. */
export class WriteAuthError extends HttpError {
  constructor(message: string) {
    super(401, message)
  }
}

const fail = (message: string): never => {
  throw new WriteAuthError(message)
}

/** The signature as untagged, lower-case COSE_Sign1 hex (#177). */
const untaggedSignature = (hex: string) => {
  const lower = hex.toLowerCase()
  return lower.startsWith(`${COSE_SIGN1_TAG}84`) ? lower.slice(COSE_SIGN1_TAG.length) : lower
}

const hexToBytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16))
const bytesToHex = (bytes: number[]) => bytes.map((b) => b.toString(16).padStart(2, '0')).join('')

/** The host the request was sent to, lower case. */
export const requestSite = (req: NextApiRequest): string => {
  const host = req.headers?.host
  return (Array.isArray(host) ? host[0] : host)?.trim().toLowerCase() ?? ''
}

/** The bearer token, or '' when there is none. */
export const bearerToken = (req: NextApiRequest): string => {
  const header = req.headers?.authorization
  const value = Array.isArray(header) ? header[0] : header
  const match = /^Bearer ([A-Za-z0-9_-]+)$/.exec(value?.trim() ?? '')
  return match?.[1] ?? ''
}

/**
 * Checks a write token against the request: a valid wallet signature by the claimed mainnet stake
 * key over the exact message, made for this site, not expired and not issued in the future.
 * Throws WriteAuthError (401) otherwise. Which airdrops the key may write is up to the route.
 */
export const verifyWriteToken = (raw: string, { site, now = Date.now() }: { site: string; now?: number }): VerifiedWriteClaim => {
  if (!raw) fail('A write token is required')
  const token = decodeAirdropWriteToken(raw) ?? fail('The write token is malformed')
  const { claim } = token

  if (!isMainnetStakeKey(claim.creatorStakeKey) || claim.creatorStakeKey !== claim.creatorStakeKey.toLowerCase()) {
    fail('The write token must be signed by a mainnet stake key')
  }
  if (!NONCE_RE.test(claim.nonce) || !ISO_RE.test(claim.issuedAt) || !SITE_RE.test(claim.site)) fail('The write token is malformed')
  if (token.signature.length > 4096 || token.key.length > 512 || !HEX_RE.test(token.signature) || !HEX_RE.test(token.key)) {
    fail('The write token is malformed')
  }

  if (!site || claim.site !== site) fail('The write token was made for another site')

  const issued = Date.parse(claim.issuedAt)
  const expiresAt = airdropWriteTokenExpiry(claim)
  if (!Number.isFinite(issued) || issued - now > WRITE_TOKEN_MAX_FUTURE_MS) fail('The write token is not valid yet; check the device clock')
  if (now >= expiresAt) fail('The write token has expired; sign a new one (if this keeps happening, check the device clock)')

  // The reward address's bytes; its stake credential (28 bytes after the header) is the key hash.
  const rewardAddress = bech32.fromWords(bech32.decode(claim.creatorStakeKey, 120).words)
  const ok = SignData.verifyData(bytesToHex(rewardAddress), bytesToHex(rewardAddress.slice(1)), new TextEncoder().encode(airdropWriteMessage(claim)), {
    signature: hexToBytes(untaggedSignature(token.signature)),
    key: hexToBytes(token.key.toLowerCase()),
  })
  if (!ok) fail("The write token's signature does not match its stake key")

  return { ...claim, expiresAt }
}

/** verifyWriteToken for this request's bearer token and site. */
export const requireWriteToken = (req: NextApiRequest, now?: number): VerifiedWriteClaim =>
  verifyWriteToken(bearerToken(req), { site: requestSite(req), now })
