import { describe, expect, it, vi } from 'vitest'
import { bech32 } from 'bech32'
import { decodeAirdropWriteToken, encodeAirdropWriteToken, WRITE_TOKEN_TTL_MS } from '@/functions/airdropWriteProof'
import { AirdropRecordError } from '@/functions/recordAirdropTx'
import { verifyWriteToken } from '@/db/writeAuth'
import { TEST_SITE, testSigner, type TestSigner } from '@/db/testing/writeTokenWallet'
import {
  batchWriteAuth,
  canComplete,
  MIN_TOKEN_LIFE_MS,
  PROOF_DECLINED_MESSAGE,
  PROOF_REFUSED_MESSAGE,
  PROOF_UNSUPPORTED_MESSAGE,
  proveCreator,
  tokenFits,
  type DataSigningApi,
  type ProofScope,
} from './payout-proof'
import { emptyPayoutState, mergePayoutState } from './payout-store'

const CREATOR = testSigner(1)
const OTHER = testSigner(2)

const rewardHex = (signer: TestSigner) => Buffer.from(bech32.fromWords(bech32.decode(signer.stakeKey, 128).words)).toString('hex')

/** A CIP-30 wallet of `signer` (the payer's account), counting its signData prompts. */
const walletOf = (signer: TestSigner, options: { decline?: boolean } = {}) => {
  const signData = vi.fn(async (address: string, payload: string) => {
    if (options.decline) throw Object.assign(new Error('user declined'), { code: 3 })
    return signer.signData(payload, address)
  })
  const api: DataSigningApi = { getRewardAddresses: async () => [rewardHex(signer)], signData }
  return { api, signData }
}

const scope: ProofScope = { creatorStakeKey: CREATOR.stakeKey, tokenId: 'lovelace', method: 'holders', site: TEST_SITE }
const NONE = { airdropId: null, writeToken: null }
const ok = vi.fn(async () => ({ id: 'x', expiresAt: '' }))

describe('proveCreator (#135)', () => {
  it('asks the wallet once and returns a token the server accepts for a new airdrop id', async () => {
    const { api, signData } = walletOf(CREATOR)
    const check = vi.fn(async () => ({ id: 'x', expiresAt: '' }))
    const result = await proveCreator(api, scope, NONE, { check, newId: () => 'A'.repeat(20) })
    expect(result).toMatchObject({ ok: true, reused: false, auth: { airdropId: 'A'.repeat(20) } })
    expect(signData).toHaveBeenCalledTimes(1)
    expect(check).toHaveBeenCalledTimes(1)
    if (!result.ok) throw new Error('unreachable')
    const claim = verifyWriteToken(result.auth.writeToken, { site: TEST_SITE, airdropId: 'A'.repeat(20) })
    expect(claim).toMatchObject({ creatorStakeKey: CREATOR.stakeKey, tokenId: 'lovelace', method: 'holders' })
  })

  it('reuses a saved token with more than an hour left: no prompt on resume', async () => {
    const { api, signData } = walletOf(CREATOR)
    const first = await proveCreator(api, scope, NONE, { check: ok })
    if (!first.ok) throw new Error('unreachable')
    const again = await proveCreator(api, scope, first.auth, { check: ok, now: () => Date.now() + WRITE_TOKEN_TTL_MS - MIN_TOKEN_LIFE_MS - 60_000 })
    expect(again).toEqual({ ok: true, auth: first.auth, reused: true })
    expect(signData).toHaveBeenCalledTimes(1)
  })

  it('signs again for the same airdrop id when the saved token is nearly expired', async () => {
    const { api, signData } = walletOf(CREATOR)
    const first = await proveCreator(api, scope, NONE, { check: ok })
    if (!first.ok) throw new Error('unreachable')
    const later = Date.now() + WRITE_TOKEN_TTL_MS - 30 * 60_000
    const again = await proveCreator(api, scope, first.auth, { check: ok, now: () => later })
    expect(again).toMatchObject({ ok: true, reused: false, auth: { airdropId: first.auth.airdropId } })
    expect(signData).toHaveBeenCalledTimes(2)
  })

  it("starts a new airdrop when the saved id isn't this wallet's (another payer, or the code before #135)", async () => {
    const other = await proveCreator(walletOf(OTHER).api, { ...scope, creatorStakeKey: OTHER.stakeKey }, NONE, { check: ok })
    if (!other.ok) throw new Error('unreachable')
    const mine = await proveCreator(walletOf(CREATOR).api, scope, other.auth, { check: ok, newId: () => 'B'.repeat(20) })
    expect(mine).toMatchObject({ ok: true, auth: { airdropId: 'B'.repeat(20) } })
    const legacy = await proveCreator(walletOf(CREATOR).api, scope, { airdropId: 'server-made-id', writeToken: null }, { check: ok, newId: () => 'C'.repeat(20) })
    expect(legacy).toMatchObject({ ok: true, auth: { airdropId: 'C'.repeat(20) } })
  })

  it('a declined prompt means no recording, with a clear note, and nothing is sent to the server', async () => {
    const check = vi.fn(ok)
    const result = await proveCreator(walletOf(CREATOR, { decline: true }).api, scope, NONE, { check })
    expect(result).toEqual({ ok: false, reason: 'declined', message: PROOF_DECLINED_MESSAGE })
    expect(check).not.toHaveBeenCalled()
  })

  it("a wallet that can't sign data says so; one signing for another account counts as declined", async () => {
    expect(await proveCreator({ getRewardAddresses: async () => [] }, scope, NONE, { check: ok })).toEqual({ ok: false, reason: 'unsupported', message: PROOF_UNSUPPORTED_MESSAGE })
    expect(await proveCreator(walletOf(OTHER).api, scope, NONE, { check: ok })).toMatchObject({ ok: false, reason: 'declined' })
  })

  it('a wallet that never answers counts as declined after the timeout, so the payout goes on', async () => {
    const api: DataSigningApi = { getRewardAddresses: async () => [rewardHex(CREATOR)], signData: () => new Promise(() => undefined) }
    expect(await proveCreator(api, scope, NONE, { check: ok, signTimeoutMs: 20 })).toMatchObject({ ok: false, reason: 'declined' })
  })

  it('with reuse off, it asks the wallet again for the same airdrop even if the saved token looks good', async () => {
    const { api, signData } = walletOf(CREATOR)
    const first = await proveCreator(api, scope, NONE, { check: ok })
    if (!first.ok) throw new Error('unreachable')
    const again = await proveCreator(api, scope, first.auth, { check: ok, reuse: false })
    expect(again).toMatchObject({ ok: true, reused: false, auth: { airdropId: first.auth.airdropId } })
    expect(signData).toHaveBeenCalledTimes(2)
  })

  it('a token the server refuses (401) means no recording', async () => {
    const result = await proveCreator(walletOf(CREATOR).api, scope, NONE, { check: async () => Promise.reject(new AirdropRecordError(401, 'no')) })
    expect(result).toEqual({ ok: false, reason: 'refused', message: PROOF_REFUSED_MESSAGE })
  })

  it('an id taken by another airdrop (409) gets a new id, with one more prompt', async () => {
    const { api, signData } = walletOf(CREATOR)
    const taken = 'D'.repeat(20)
    const ids = [taken, 'E'.repeat(20)]
    const check = vi.fn(async (token: string) => {
      if (decodeAirdropWriteToken(token)!.claim.airdropId === taken) throw new AirdropRecordError(409, 'taken')
      return { id: 'E'.repeat(20), expiresAt: '' }
    })
    const result = await proveCreator(api, scope, NONE, { check, newId: () => ids.shift()! })
    expect(result).toMatchObject({ ok: true, auth: { airdropId: 'E'.repeat(20) } })
    expect(signData).toHaveBeenCalledTimes(2)
  })

  it('keeps the token when the history is down or the check times out: the batches are recorded later', async () => {
    for (const failure of [...[408, 425, 429, 503].map((status): Error => new AirdropRecordError(status, 'later')), new Error('Could not record airdrop: timed out')]) {
      const result = await proveCreator(walletOf(CREATOR).api, scope, NONE, { check: async () => Promise.reject(failure) })
      expect(result).toMatchObject({ ok: true, reused: false })
    }
  })
})

describe('tokenFits', () => {
  const token = (claim: Partial<Record<string, string | null>>) =>
    encodeAirdropWriteToken({
      claim: { site: TEST_SITE, airdropId: 'A'.repeat(20), creatorStakeKey: CREATOR.stakeKey, tokenId: 'lovelace', method: 'holders', nonce: '0'.repeat(32), issuedAt: new Date().toISOString(), ...claim } as never,
      signature: 'aa',
      key: 'bb',
    })
  it('fits only the same airdrop, creator, token, method and site, while live', () => {
    const id = 'A'.repeat(20)
    expect(tokenFits({ airdropId: id, writeToken: token({}) }, scope)).toBe(true)
    expect(tokenFits({ airdropId: 'B'.repeat(20), writeToken: token({}) }, scope)).toBe(false)
    expect(tokenFits({ airdropId: id, writeToken: token({ creatorStakeKey: OTHER.stakeKey }) }, scope)).toBe(false)
    expect(tokenFits({ airdropId: id, writeToken: token({ tokenId: 'abc' }) }, scope)).toBe(false)
    expect(tokenFits({ airdropId: id, writeToken: token({ method: null }) }, scope)).toBe(false)
    expect(tokenFits({ airdropId: id, writeToken: token({ site: 'example.com' }) }, scope)).toBe(false)
    expect(tokenFits({ airdropId: id, writeToken: token({ issuedAt: new Date(Date.now() - WRITE_TOKEN_TTL_MS - 1).toISOString() }) }, scope)).toBe(false)
    expect(tokenFits({ airdropId: id, writeToken: 'not-a-token' }, scope)).toBe(false)
  })
})

describe('saved payout state keeps the airdrop id with its write token (#135)', () => {
  const base = { ...emptyPayoutState(), airdropId: 'a1', writeToken: 't1' }
  it("takes both from the tab that changed them, never one tab's id with the other's token", () => {
    const mine = { ...base, airdropId: 'a2', writeToken: 't2' }
    const stored = { ...base, airdropId: 'a3', writeToken: 't3' }
    expect(mergePayoutState(mine, stored, base)).toMatchObject({ airdropId: 'a2', writeToken: 't2' })
    expect(mergePayoutState({ ...base, writeToken: 't4' }, stored, base)).toMatchObject({ airdropId: 'a1', writeToken: 't4' })
    expect(mergePayoutState(base, stored, base)).toMatchObject({ airdropId: 'a3', writeToken: 't3' })
    expect(mergePayoutState(base, { ...stored, airdropId: null, writeToken: null }, base)).toMatchObject({ airdropId: 'a1', writeToken: 't1' })
  })
})

describe('which airdrop and token a paid batch is recorded with (#135)', () => {
  const tokenOf = (airdropId: string, creator: string, issuedAt = Date.now()) =>
    encodeAirdropWriteToken({
      claim: { site: TEST_SITE, airdropId, creatorStakeKey: creator, tokenId: 'lovelace', method: null, nonce: '0'.repeat(32), issuedAt: new Date(issuedAt).toISOString() },
      signature: 'aa',
      key: 'bb',
    })
  const ME = 'stake1me'
  const auth = { airdropId: 'a1', writeToken: tokenOf('a1', ME) }
  const expired = Date.now() - WRITE_TOKEN_TTL_MS - 1

  it("uses this run's proof for the payer's own new batches", () => {
    expect(batchWriteAuth({}, ME, auth)).toEqual({ creator: ME, airdropId: 'a1', writeToken: auth.writeToken })
    expect(batchWriteAuth({ creator: ME, airdropId: null }, ME, auth)).toEqual({ creator: ME, airdropId: 'a1', writeToken: auth.writeToken })
  })

  it("never gives another wallet's batch this run's id or token", () => {
    expect(batchWriteAuth({ creator: 'stake1other', airdropId: null }, ME, auth)).toEqual({ creator: 'stake1other', airdropId: null, writeToken: null })
    const theirs = tokenOf('b1', 'stake1other')
    expect(batchWriteAuth({ creator: 'stake1other', airdropId: 'b1', writeToken: theirs }, ME, auth)).toEqual({ creator: 'stake1other', airdropId: 'b1', writeToken: theirs })
  })

  it("never uses a proof whose token is another wallet's (a stale state after a takeover)", () => {
    expect(batchWriteAuth({}, ME, { airdropId: 'a1', writeToken: tokenOf('a1', 'stake1other') })).toEqual({ creator: ME, airdropId: null, writeToken: null })
  })

  it("keeps a batch's own live token, and replaces an expired one only with a proof for the same airdrop", () => {
    const own = tokenOf('a1', ME)
    expect(batchWriteAuth({ creator: ME, airdropId: 'a1', writeToken: own }, ME, null).writeToken).toBe(own)
    expect(batchWriteAuth({ creator: ME, airdropId: 'a1', writeToken: tokenOf('a1', ME, expired) }, ME, auth).writeToken).toBe(auth.writeToken)
    const other = tokenOf('a0', ME, expired)
    expect(batchWriteAuth({ creator: ME, airdropId: 'a0', writeToken: other }, ME, auth)).toEqual({ creator: ME, airdropId: 'a0', writeToken: other })
  })

  it("completes only when none of this airdrop's batches, nor the payer's unassigned ones, wait", () => {
    expect(canComplete([], auth, ME)).toBe(true)
    expect(canComplete([], null, ME)).toBe(false)
    expect(canComplete([{ airdropId: 'a1' }], auth, ME)).toBe(false)
    expect(canComplete([{ airdropId: null, creator: ME }], auth, ME)).toBe(false)
    // another payer's leftovers (before a takeover) don't hold this airdrop back
    expect(canComplete([{ airdropId: null, creator: 'stake1other' }, { airdropId: 'b1', creator: 'stake1other' }], auth, ME)).toBe(true)
  })
})
