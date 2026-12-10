import { describe, expect, it } from 'vitest'
import {
  airdropWriteMessage,
  airdropWriteMessageHex,
  airdropWriteTokenExpiry,
  decodeAirdropWriteToken,
  encodeAirdropWriteToken,
  makeAirdropWriteToken,
  newAirdropId,
  WRITE_TOKEN_TTL_MS,
  type AirdropWriteClaim,
} from './airdropWriteProof'

const claim: AirdropWriteClaim = {
  site: 'adadrop.app',
  airdropId: 'AbCdEfGhIjKlMnOpQr_-',
  creatorStakeKey: 'stake1u9ew2ha4cs9v9eaqq6g2j2w0hyhut0qshafcum0cm4p4qdgh5ce76',
  tokenId: 'lovelace',
  method: null,
  nonce: '0123456789abcdef0123456789abcdef',
  issuedAt: '2026-12-10T10:00:00.000Z',
}

describe('airdropWriteProof', () => {
  it('builds the exact message the wallet shows and signs', () => {
    expect(airdropWriteMessage(claim)).toBe(
      [
        'ADA Drop: confirm you are creating this airdrop, so its history can be saved.',
        'This signature cannot move funds.',
        '',
        'action: record-airdrop',
        'site: adadrop.app',
        'airdrop: AbCdEfGhIjKlMnOpQr_-',
        `stake: ${claim.creatorStakeKey}`,
        'token: lovelace',
        'method: none',
        `nonce: ${claim.nonce}`,
        'issued: 2026-12-10T10:00:00.000Z',
      ].join('\n'),
    )
    expect(Buffer.from(airdropWriteMessageHex(claim), 'hex').toString('utf8')).toBe(airdropWriteMessage(claim))
  })

  it('round-trips a token and rejects anything else', () => {
    const token = encodeAirdropWriteToken({ claim, signature: 'aa', key: 'bb' })
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(decodeAirdropWriteToken(token)).toEqual({ claim, signature: 'aa', key: 'bb' })
    for (const bad of ['', 'not json!', Buffer.from('{"claim":{}}').toString('base64url'), Buffer.from('[1]').toString('base64url'), 'x'.repeat(9000)]) {
      expect(decodeAirdropWriteToken(bad)).toBeNull()
    }
  })

  it('signs a fresh claim through the wallet and expires after the TTL', async () => {
    const seen: string[] = []
    const token = await makeAirdropWriteToken(
      { site: 's', airdropId: 'id', creatorStakeKey: 'stake1x', tokenId: 'lovelace', method: 'custom' },
      async (payload) => (seen.push(payload), { signature: 'cc', key: 'dd' }),
      Date.parse('2026-12-10T10:00:00.000Z'),
    )
    const decoded = decodeAirdropWriteToken(token)!
    expect(decoded.claim).toMatchObject({ method: 'custom', issuedAt: '2026-12-10T10:00:00.000Z' })
    expect(decoded.claim.nonce).toMatch(/^[0-9a-f]{32}$/)
    expect(seen).toEqual([airdropWriteMessageHex(decoded.claim)])
    expect(airdropWriteTokenExpiry(decoded.claim)).toBe(Date.parse('2026-12-10T10:00:00.000Z') + WRITE_TOKEN_TTL_MS)
  })

  it('makes 20-character URL-safe ids', () => {
    const ids = new Set(Array.from({ length: 50 }, () => newAirdropId()))
    expect(ids.size).toBe(50)
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{20}$/)
  })
})
