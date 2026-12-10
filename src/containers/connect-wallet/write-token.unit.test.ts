import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bech32 } from 'bech32'
import { WRITE_TOKEN_TTL_MS } from '@/functions/airdropWriteProof'
import { verifyWriteToken } from '@/db/writeAuth'
import { AirdropRecordError } from '@/functions/recordAirdropTx'
import { TEST_SITE, testSigner, type TestSigner } from '@/db/testing/writeTokenWallet'
import {
  confirmConnectedWallet,
  forgetWalletProof,
  isDecline,
  MIN_TOKEN_LIFE_MS,
  PROOF_REFUSED_NOTE,
  refuseWalletProof,
  signWalletProof,
  walletProofRefusal,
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
  // POST /api/airdrops (the token check at connect): accepted unless a test says otherwise
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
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

/** The real check route's answer for a bearer token, on TEST_SITE. */
const serverCheck = vi.fn(async (_url: string, init?: RequestInit) => {
  const token = String((init?.headers as Record<string, string>)?.Authorization ?? '').replace(/^Bearer /, '')
  try {
    return new Response(JSON.stringify(verifyWriteToken(token, { site: TEST_SITE })), { status: 200 })
  } catch (error) {
    return new Response(JSON.stringify({ error: (error as Error).message }), { status: 401 })
  }
})

describe('the token is checked with the server at connect (#177)', () => {
  it('a new token is checked once, right after signing; a live one connects without a check', async () => {
    serverCheck.mockClear()
    vi.stubGlobal('fetch', serverCheck)
    const { api } = walletOf(WALLET)
    expect(await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE)).toBe(true)
    expect(serverCheck).toHaveBeenCalledTimes(1)
    const [url, init] = serverCheck.mock.calls[0]
    expect(url).toBe('/api/airdrops')
    expect(init).toMatchObject({ method: 'POST', headers: { Authorization: `Bearer ${walletWriteToken(WALLET.stakeKey)}` } })
    expect(walletProofState(WALLET.stakeKey)).toBe('signed')
    expect(walletProofRefusal(WALLET.stakeKey)).toBeNull()
    await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE)
    expect(serverCheck).toHaveBeenCalledTimes(1)
  })

  it('a refused token is forgotten: the wallet connects without one, with the reason, and the next connect signs again', async () => {
    const { api, signData } = walletOf(WALLET)
    const refuse = async () => Promise.reject(new AirdropRecordError(401, "The write token's signature does not match its stake key"))
    expect(await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE, { checkToken: refuse })).toBe(true)
    expect(walletWriteToken(WALLET.stakeKey)).toBeNull()
    expect(walletProofState(WALLET.stakeKey)).toBe('unsupported') // connected, history waits
    expect(walletProofRefusal(WALLET.stakeKey)).toMatch(/does not match/)
    expect(PROOF_REFUSED_NOTE).toMatch(/connects again and signs/)
    // a reload: connect again
    vi.resetModules()
    expect((await import('./write-token')).walletProofState(WALLET.stakeKey)).toBe('missing')
    // the next connect on this page signs again, and an accepted token clears the refusal
    expect(await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE, { checkToken: async () => undefined })).toBe(true)
    expect(signData).toHaveBeenCalledTimes(2)
    expect(walletProofState(WALLET.stakeKey)).toBe('signed')
    expect(walletProofRefusal(WALLET.stakeKey)).toBeNull()
  })

  it('a 403 is a refusal too', async () => {
    const { api } = walletOf(WALLET)
    await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE, { checkToken: async () => Promise.reject(new AirdropRecordError(403, 'Forbidden')) })
    expect(walletWriteToken(WALLET.stakeKey)).toBeNull()
    expect(walletProofRefusal(WALLET.stakeKey)).toBe('Forbidden')
  })

  it('an outage or a server error keeps the token: each history write checks it again', async () => {
    for (const failure of [new Error('Failed to fetch'), new AirdropRecordError(503, 'Database unavailable'), new AirdropRecordError(400, 'Bad request')]) {
      forgetWalletProof(WALLET.stakeKey)
      const { api } = walletOf(WALLET)
      expect(await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE, { checkToken: async () => Promise.reject(failure) })).toBe(true)
      expect(walletProofState(WALLET.stakeKey)).toBe('signed')
      expect(walletProofRefusal(WALLET.stakeKey)).toBeNull()
    }
  })

  it('a check that never answers connects with the token unchecked, after the timeout', async () => {
    const { api } = walletOf(WALLET)
    const hang = () => new Promise<never>(() => undefined)
    expect(await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE, { checkToken: hang, checkTimeoutMs: 20 })).toBe(true)
    expect(walletProofState(WALLET.stakeKey)).toBe('signed')
  })

  it("after a refusal, a new token another tab saved meanwhile is used: connect doesn't sign again", async () => {
    const { api, signData } = walletOf(WALLET)
    await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE, { checkToken: async () => Promise.reject(new AirdropRecordError(401, 'refused')) })
    const other = walletOf(WALLET)
    // another tab's connect, written to the shared storage (this page's flags untouched)
    const token = await (await import('@/functions/airdropWriteProof')).makeAirdropWriteToken({ site: TEST_SITE, creatorStakeKey: WALLET.stakeKey }, (p) => other.api.signData!(rewardHex(WALLET), p))
    localStorage.setItem('ada-drop:wallet-proofs:v1', JSON.stringify({ [WALLET.stakeKey]: { token } }))
    expect(await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE)).toBe(true)
    expect(signData).toHaveBeenCalledTimes(1)
    expect(walletWriteToken(WALLET.stakeKey)).toBe(token)
    expect(walletProofState(WALLET.stakeKey)).toBe('signed')
  })

  it('a refusal of an older token never forgets the newer one that replaced it', async () => {
    const { api } = walletOf(WALLET)
    await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE)
    const first = walletWriteToken(WALLET.stakeKey)!
    forgetWalletProof(WALLET.stakeKey)
    await confirmConnectedWallet(api, WALLET.stakeKey, TEST_SITE)
    const second = walletWriteToken(WALLET.stakeKey)!
    expect(second).not.toBe(first)
    refuseWalletProof(WALLET.stakeKey, first)
    expect(walletWriteToken(WALLET.stakeKey)).toBe(second)
    expect(walletProofRefusal(WALLET.stakeKey)).toBeNull()
    refuseWalletProof(WALLET.stakeKey, second)
    expect(walletWriteToken(WALLET.stakeKey)).toBeNull()
    expect(walletProofRefusal(WALLET.stakeKey)).not.toBeNull()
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
