import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bech32 } from 'bech32'
import { WRITE_TOKEN_TTL_MS } from '@/functions/airdropWriteProof'
import { verifyWriteToken } from '@/db/writeAuth'
import { TEST_SITE, testSigner, type TestSigner } from '@/db/testing/writeTokenWallet'
import {
  confirmConnectedWallet,
  forgetWalletProof,
  isDecline,
  MIN_TOKEN_LIFE_MS,
  signWalletProof,
  walletProofState,
  walletWriteToken,
  type DataSigningApi,
} from './write-token'

const WALLET = testSigner(1)
const OTHER = testSigner(2)
const rewardHex = (signer: TestSigner) => Buffer.from(bech32.fromWords(bech32.decode(signer.stakeKey, 128).words)).toString('hex')

/** A CIP-30 wallet of `signer`, counting its signData prompts. */
const walletOf = (signer: TestSigner, sign: 'yes' | 'decline' | 'fail' | 'hang' = 'yes') => {
  const signData = vi.fn(async (address: string, payload: string) => {
    if (sign === 'decline') throw Object.assign(new Error('user declined'), { code: 3 })
    if (sign === 'fail') throw new Error('Ledger: INS_NOT_SUPPORTED')
    if (sign === 'hang') return new Promise<never>(() => undefined)
    return signer.signData(payload, address)
  })
  const api: DataSigningApi = { getRewardAddresses: async () => [rewardHex(signer)], signData }
  return { api, signData }
}

beforeEach(() => {
  const mem = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) })
  vi.stubGlobal('location', { host: TEST_SITE })
  forgetWalletProof(WALLET.stakeKey)
  forgetWalletProof(OTHER.stakeKey)
})

describe('the wallet proof, signed at connect (#135)', () => {
  it('connecting signs once; the token is valid on the server for this wallet and site', async () => {
    const { api, signData } = walletOf(WALLET)
    expect(await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE)).toBe(true)
    expect(signData).toHaveBeenCalledTimes(1)
    const token = walletWriteToken(WALLET.stakeKey)!
    expect(verifyWriteToken(token, { site: TEST_SITE }).creatorStakeKey).toBe(WALLET.stakeKey)
    // connecting again while it has more than an hour left asks nothing
    expect(await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE)).toBe(true)
    expect(signData).toHaveBeenCalledTimes(1)
  })

  it('a reload with a live token stays connected, with no prompt', async () => {
    const { api } = walletOf(WALLET)
    await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE)
    expect(walletProofState(WALLET.stakeKey, { now: Date.now() + WRITE_TOKEN_TTL_MS - 60_000 })).toBe('signed')
  })

  it('a reload with an expired (or no) token means disconnected; connecting again prompts', async () => {
    const { api, signData } = walletOf(WALLET)
    expect(walletProofState(WALLET.stakeKey)).toBe('missing')
    await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE)
    const later = Date.now() + WRITE_TOKEN_TTL_MS
    expect(walletProofState(WALLET.stakeKey, { now: later })).toBe('missing')
    expect(walletWriteToken(WALLET.stakeKey, later)).toBeNull()
    expect(await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE, { now: later })).toBe(true)
    expect(signData).toHaveBeenCalledTimes(2)
  })

  it('a new airdrop needs more than an hour left: under that, connect signs again', async () => {
    const { api, signData } = walletOf(WALLET)
    const issued = Date.now() - WRITE_TOKEN_TTL_MS + 30 * 60_000 // 30 minutes left
    await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE, { now: issued })
    expect(walletProofState(WALLET.stakeKey)).toBe('signed')
    expect(walletProofState(WALLET.stakeKey, { minLifeMs: MIN_TOKEN_LIFE_MS })).toBe('missing')
    await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE)
    expect(signData).toHaveBeenCalledTimes(2)
    expect(walletProofState(WALLET.stakeKey, { minLifeMs: MIN_TOKEN_LIFE_MS })).toBe('signed')
  })

  it('a declined signature cancels the connect and keeps no token', async () => {
    const { api } = walletOf(WALLET, 'decline')
    expect(await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE)).toBe(false)
    expect(walletProofState(WALLET.stakeKey)).toBe('missing')
    expect(walletWriteToken(WALLET.stakeKey)).toBeNull()
  })

  it('a wallet without signData connects without a token, and stays so for a day (no re-ask on reload)', async () => {
    const api = { getRewardAddresses: async () => [rewardHex(WALLET)] }
    expect(await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE)).toBe(true)
    expect(walletProofState(WALLET.stakeKey, { minLifeMs: MIN_TOKEN_LIFE_MS })).toBe('unsupported')
    expect(walletWriteToken(WALLET.stakeKey)).toBeNull()
    vi.resetModules()
    const reloaded = await import('./write-token')
    expect(reloaded.walletProofState(WALLET.stakeKey)).toBe('unsupported')
    expect(reloaded.walletProofState(WALLET.stakeKey, { now: Date.now() + WRITE_TOKEN_TTL_MS + 1 })).toBe('missing')
  })

  it('a signing error without a decline code, or no answer, connects without a token for this page only: a reload asks again', async () => {
    for (const api of [walletOf(WALLET, 'fail').api, walletOf(WALLET, 'hang').api]) {
      forgetWalletProof(WALLET.stakeKey)
      expect(await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE, { timeoutMs: 20 })).toBe(true)
      expect(walletProofState(WALLET.stakeKey)).toBe('unsupported')
      expect(walletWriteToken(WALLET.stakeKey)).toBeNull()
      vi.resetModules()
      expect((await import('./write-token')).walletProofState(WALLET.stakeKey)).toBe('missing')
    }
    expect(await signWalletProof(walletOf(WALLET, 'hang').api, WALLET.stakeKey, TEST_SITE, { timeoutMs: 20 })).toEqual({ ok: false, reason: 'failed' })
    // a later connect that signs replaces it
    forgetWalletProof(WALLET.stakeKey)
    await confirmConnectedWallet(walletOf(WALLET, 'fail').api, WALLET.stakeKey, TEST_SITE)
    forgetWalletProof(WALLET.stakeKey)
    await confirmConnectedWallet(walletOf(WALLET).api, WALLET.stakeKey, TEST_SITE)
    expect(walletProofState(WALLET.stakeKey)).toBe('signed')
  })

  it("an account switch signs again: one wallet's token is never another's", async () => {
    const { api } = walletOf(WALLET)
    await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE)
    expect(walletProofState(OTHER.stakeKey)).toBe('missing')
    expect(walletWriteToken(OTHER.stakeKey)).toBeNull()
    // the wallet reports another account than the one connected: treated as a decline
    expect(await signWalletProof(api, OTHER.stakeKey, TEST_SITE)).toEqual({ ok: false, reason: 'declined' })
  })

  it("a token made for another site isn't used here", async () => {
    const { api } = walletOf(WALLET)
    await confirmConnectedWallet(api, WALLET.stakeKey, 'evil.example')
    expect(walletWriteToken(WALLET.stakeKey)).toBeNull()
    expect(walletProofState(WALLET.stakeKey)).toBe('missing')
  })

  it('tells a decline by its CIP-30 code only, never by its text', () => {
    expect(isDecline({ code: 3 })).toBe(true)
    expect(isDecline(Object.assign(new Error('x'), { code: 3 }))).toBe(true)
    for (const other of [{ code: -3, info: 'refused' }, new Error('User declined to sign'), { info: 'user declined' }, { code: 1, info: 'proof generation failed' }, null]) {
      expect(isDecline(other)).toBe(false)
    }
  })

  it('an error that only says "declined" in its text, without the code, connects without a token', async () => {
    const api: DataSigningApi = { getRewardAddresses: async () => [rewardHex(WALLET)], signData: async () => Promise.reject(new Error('User declined to sign')) }
    expect(await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE)).toBe(true)
    expect(walletProofState(WALLET.stakeKey)).toBe('unsupported')
    expect(walletWriteToken(WALLET.stakeKey)).toBeNull()
    vi.resetModules()
    expect((await import('./write-token')).walletProofState(WALLET.stakeKey)).toBe('missing')
  })
})

describe('the payout step asks the wallet for nothing but its transactions (#135)', () => {
  it('no signData in the payout step or its history helpers', () => {
    const dir = join(__dirname, '../new-airdrop')
    for (const file of ['steps/run-payout.tsx', 'helpers/payout-history.ts', 'helpers/payout-session.ts', 'helpers/payout-wallet.ts', 'index.tsx']) {
      expect(readFileSync(join(dir, file), 'utf8'), file).not.toMatch(/signData|signWalletProof|confirmConnectedWallet/)
    }
  })
})
