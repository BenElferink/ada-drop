import { bech32 } from 'bech32'

/**
 * DRep IDs come in several forms. The chain API takes the CIP-129 `drep1…` form, so every accepted
 * form is turned into it: one canonical ID per DRep, which also de-duplicates rows typed in two forms.
 *
 * Accepted:
 * - CIP-129 `drep1…` (29 bytes: header 0x22 = key hash, 0x23 = script hash)
 * - CIP-105 (legacy) `drep1…` (28-byte key hash) and `drep_script1…` (28-byte script hash)
 * - CIP-129 hex (58 characters, header 22 or 23)
 *
 * Rejected, each with a reason:
 * - 56-character hex: a bare hash doesn't say whether it is a key or a script DRep
 * - `drep_vk1…`: a public key, not an ID; the DRep's `drep1…` ID is what explorers show
 * - `drep_always_abstain` / `drep_always_no_confidence`: voting options, not DReps anyone runs
 */

const KEY_HEADER = 0x22
const SCRIPT_HEADER = 0x23
const HASH_BYTES = 28

export type DrepIdResult = { ok: true; drepId: string } | { ok: false; error: string }

const INVALID: DrepIdResult = { ok: false, error: 'Not a DRep ID (use the drep1… ID)' }

const encode = (header: number, hash: Uint8Array): DrepIdResult => ({
  ok: true,
  drepId: bech32.encode('drep', bech32.toWords([header, ...hash]), 1023),
})

const fromCip129Bytes = (bytes: Uint8Array): DrepIdResult =>
  bytes.length === HASH_BYTES + 1 && (bytes[0] === KEY_HEADER || bytes[0] === SCRIPT_HEADER) ? encode(bytes[0], bytes.subarray(1)) : INVALID

// runs in the browser too, where there is no Buffer
const hexToBytes = (hex: string) => Uint8Array.from(hex.match(/../g) || [], (byte) => parseInt(byte, 16))

const decodeBech32 = (str: string): { prefix: string; bytes: Uint8Array } | null => {
  try {
    const { prefix, words } = bech32.decode(str, 1023)
    return { prefix, bytes: Uint8Array.from(bech32.fromWords(words)) }
  } catch {
    return null
  }
}

export const normalizeDrepId = (input: string): DrepIdResult => {
  const str = (input || '').trim()
  if (!str) return INVALID

  const lower = str.toLowerCase()
  if (lower === 'drep_always_abstain' || lower === 'drep_always_no_confidence')
    return { ok: false, error: '"Always abstain" and "always no confidence" are not DReps' }

  if (/^[0-9a-f]+$/i.test(str)) {
    if (str.length === (HASH_BYTES + 1) * 2) return fromCip129Bytes(hexToBytes(str))
    if (str.length === HASH_BYTES * 2) return { ok: false, error: 'A bare hash could be a key or a script DRep (use the drep1… ID)' }
    return INVALID
  }

  const decoded = decodeBech32(str)
  if (!decoded) return INVALID
  const { prefix, bytes } = decoded

  if (prefix === 'drep') {
    if (bytes.length === HASH_BYTES) return encode(KEY_HEADER, bytes)
    return fromCip129Bytes(bytes)
  }
  if (prefix === 'drep_script') return bytes.length === HASH_BYTES ? encode(SCRIPT_HEADER, bytes) : INVALID
  if (prefix === 'drep_vk') return { ok: false, error: 'This is a DRep public key (use the drep1… ID)' }

  return INVALID
}
