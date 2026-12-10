/**
 * The creator's proof for the airdrop history (#135): one CIP-30 `signData` from the paying wallet's
 * reward address, asked before the payout's signing and never during it. The server records a TX
 * only with this write token, so it is kept with the payout's saved state and with each batch that
 * waits to be recorded.
 */
import type { AirdropMethodCode } from '@/@types'
import {
  airdropWriteTokenExpiry,
  decodeAirdropWriteToken,
  makeAirdropWriteToken,
  newAirdropId,
  WRITE_TOKEN_MAX_FUTURE_MS,
  type WalletDataSignature,
} from '@/functions/airdropWriteProof'
import { AirdropRecordError, checkAirdropWriteToken } from '@/functions/recordAirdropTx'
import { rewardAddressToBech32 } from './payout-wallet'

export type AirdropAuth = { airdropId: string; writeToken: string }

/** What a proof is for: the airdrop's creator, token and method, on this site. */
export type ProofScope = { creatorStakeKey: string; tokenId: string; method: AirdropMethodCode | null; site: string }

/** A saved token is reused for a new run only while it has at least this long left. */
export const MIN_TOKEN_LIFE_MS = 60 * 60_000

/** The id and creator a write token was made for, or null if it isn't one. */
export const writeTokenClaim = (writeToken: string | null | undefined) => (writeToken ? (decodeAirdropWriteToken(writeToken)?.claim ?? null) : null)

/** Whether a write token is still within its lifetime (less `minLifeMs`); the server checks the rest. */
export const writeTokenLive = (writeToken: string | null | undefined, minLifeMs = 0, now = Date.now()): boolean => {
  const claim = writeTokenClaim(writeToken)
  return !!claim && Date.parse(claim.issuedAt) <= now + WRITE_TOKEN_MAX_FUTURE_MS && airdropWriteTokenExpiry(claim) - now > minLifeMs
}

/** Whether `auth.writeToken` proves `scope` for `auth.airdropId` and has `minLifeMs` left. */
export const tokenFits = (
  auth: { airdropId?: string | null; writeToken?: string | null } | null | undefined,
  scope: ProofScope,
  minLifeMs = 0,
  now = Date.now(),
): auth is AirdropAuth => {
  const claim = writeTokenClaim(auth?.writeToken)
  return (
    !!claim &&
    !!auth?.airdropId &&
    claim.airdropId === auth.airdropId &&
    claim.creatorStakeKey === scope.creatorStakeKey &&
    claim.tokenId === scope.tokenId &&
    (claim.method ?? null) === scope.method &&
    claim.site === scope.site &&
    writeTokenLive(auth.writeToken, minLifeMs, now)
  )
}

export type DataSigningApi = {
  getRewardAddresses?: () => Promise<string[]>
  signData?: (address: string, payload: string) => Promise<WalletDataSignature>
}

export type ProofResult =
  | { ok: true; auth: AirdropAuth; reused: boolean }
  | { ok: false; reason: 'declined' | 'refused' | 'unsupported'; message: string }

export const PROOF_DECLINED_MESSAGE =
  "This payout won't be saved to the airdrop history: the wallet didn't confirm it. The payout itself is not affected."
export const PROOF_UNSUPPORTED_MESSAGE =
  "This payout won't be saved to the airdrop history: this wallet can't sign the confirmation message. The payout itself is not affected."
export const PROOF_REFUSED_MESSAGE =
  "This payout won't be saved to the airdrop history: the server didn't accept the wallet's confirmation. The payout itself is not affected."

/** A wallet that neither signs nor declines (some leave the promise pending when the popup is closed). */
export const SIGN_DATA_TIMEOUT_MS = 3 * 60_000

/** Answers worth trying again later: the token is kept and the batches are recorded then. */
const PASSING = new Set([408, 425, 429, 503])

class Unsupported extends Error {}

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The wallet did not answer')), ms)
    promise.then(
      (value) => (clearTimeout(timer), resolve(value)),
      (error) => (clearTimeout(timer), reject(error)),
    )
  })

type ProofDeps = {
  check?: typeof checkAirdropWriteToken
  now?: () => number
  newId?: () => string
  signTimeoutMs?: number
  /** false: always ask the wallet, even if the saved token still looks good (the server refused it). */
  reuse?: boolean
}

/**
 * A write token for this payout's airdrop: the saved one while it fits `scope` and has an hour left,
 * otherwise a new signature. It keeps the saved airdrop id when that id is this creator's, so a
 * resumed payout stays one airdrop. Never throws: a declined or refused proof means the payout runs
 * without recording.
 */
export const proveCreator = async (
  api: DataSigningApi,
  scope: ProofScope,
  saved: { airdropId: string | null; writeToken: string | null },
  { check = checkAirdropWriteToken, now = Date.now, newId = newAirdropId, signTimeoutMs = SIGN_DATA_TIMEOUT_MS, reuse = true }: ProofDeps = {},
): Promise<ProofResult> => {
  if (reuse && tokenFits(saved, scope, MIN_TOKEN_LIFE_MS, now())) return { ok: true, auth: saved, reused: true }

  const sign = async (airdropId: string): Promise<AirdropAuth> => {
    if (typeof api.signData !== 'function' || typeof api.getRewardAddresses !== 'function') throw new Unsupported('The wallet cannot sign data')
    const address = (await api.getRewardAddresses()).find((a) => rewardAddressToBech32(a) === scope.creatorStakeKey)
    if (!address) throw new Error("The wallet has no reward address for the payer's stake key")
    const { creatorStakeKey, tokenId, method, site } = scope
    const writeToken = await makeAirdropWriteToken(
      { site, airdropId, creatorStakeKey, tokenId, method },
      (payload) => withTimeout(api.signData!(address, payload), signTimeoutMs),
      now(),
    )
    return { airdropId, writeToken }
  }

  // the saved id only if this creator's own earlier token was for it (an id saved by another
  // wallet's run, or by the code before #135, may not be theirs)
  const savedClaim = writeTokenClaim(saved.writeToken)
  const reuseId = !!saved.airdropId && savedClaim?.airdropId === saved.airdropId && savedClaim.creatorStakeKey === scope.creatorStakeKey

  const proveAndCheck = async (airdropId: string): Promise<AirdropAuth> => {
    const auth = await sign(airdropId)
    try {
      await check(auth.writeToken, { timeoutMs: 15_000 })
    } catch (error) {
      // refused for good (401, 409): the caller decides; offline, busy or history down: record later
      if (error instanceof AirdropRecordError && !PASSING.has(error.status)) throw error
      console.error('Airdrop history proof not checked:', error)
    }
    return auth
  }

  try {
    try {
      return { ok: true, auth: await proveAndCheck(reuseId ? saved.airdropId! : newId()), reused: false }
    } catch (error) {
      // the id is taken (another airdrop's): a new id, one more prompt
      if (!(error instanceof AirdropRecordError && error.status === 409)) throw error
      return { ok: true, auth: await proveAndCheck(newId()), reused: false }
    }
  } catch (error) {
    console.error('Airdrop history proof failed:', error)
    if (error instanceof AirdropRecordError) return { ok: false, reason: 'refused', message: PROOF_REFUSED_MESSAGE }
    if (error instanceof Unsupported) return { ok: false, reason: 'unsupported', message: PROOF_UNSUPPORTED_MESSAGE }
    return { ok: false, reason: 'declined', message: PROOF_DECLINED_MESSAGE }
  }
}

type BatchRef = { airdropId?: string | null; creator?: string; writeToken?: string | null }

/**
 * The airdrop id and write token a paid batch is recorded with: its own, or this run's proof when
 * the batch is this payer's and belongs to (or has no) airdrop yet. Never another wallet's.
 */
export const batchWriteAuth = (batch: BatchRef, payer: string, auth: AirdropAuth | null, now = Date.now()) => {
  const creator = batch.creator ?? payer
  const proof = creator === payer && auth && writeTokenClaim(auth.writeToken)?.creatorStakeKey === creator ? auth : null
  const airdropId = batch.airdropId ?? proof?.airdropId ?? null
  const own = batch.writeToken && writeTokenLive(batch.writeToken, 0, now) ? batch.writeToken : null
  const writeToken = own ?? (proof && proof.airdropId === airdropId ? proof.writeToken : (batch.writeToken ?? null))
  return { creator, airdropId, writeToken }
}

/** Whether this run's airdrop may be completed: none of its batches (or the payer's unassigned ones) wait. */
export const canComplete = (unrecorded: readonly BatchRef[], auth: AirdropAuth | null, payer: string): auth is AirdropAuth => {
  if (!auth) return false
  const creator = writeTokenClaim(auth.writeToken)?.creatorStakeKey
  return !unrecorded.some((b) => b.airdropId === auth.airdropId || (!b.airdropId && (b.creator ?? payer) === creator))
}
