/**
 * The connected wallet's proof for the airdrop history (#135): one CIP-30 `signData` from its
 * reward address, signed when the wallet connects. The server records an airdrop's TXs only with
 * its creator's token, so it is kept in this browser per stake key until it expires; a wallet
 * without a live one is asked to connect (and sign) again.
 *
 * A wallet that can't sign data (no `signData`, or an error that isn't a decline, like some
 * hardware wallets) connects without a token: its payouts run, but aren't saved to the history.
 */
import { airdropWriteTokenExpiry, decodeAirdropWriteToken, makeAirdropWriteToken, WRITE_TOKEN_MAX_FUTURE_MS, WRITE_TOKEN_TTL_MS, type WalletDataSignature } from '@/functions/airdropWriteProof'
import { AirdropRecordError, checkAirdropWriteToken } from '@/functions/recordAirdropTx'
import { bech32 } from 'bech32'

/** A new airdrop needs a token with at least this long left, so it can't expire mid-payout. */
export const MIN_TOKEN_LIFE_MS = 60 * 60_000
/** A wallet that neither signs nor declines (some leave the promise pending when the popup is closed). */
export const SIGN_DATA_TIMEOUT_MS = 2 * 60_000
/** How long connect waits for the server to check a new token; past that it connects with it unchecked. */
export const TOKEN_CHECK_TIMEOUT_MS = 20_000

export const SIGN_DECLINED_MESSAGE = "The wallet didn't sign the confirmation message, so it isn't connected. Connect again and sign it to continue."
export const NO_SIGN_DATA_NOTE =
  "This payout isn't saved to the airdrop history: this wallet can't sign the confirmation message. It's kept in this browser in case the wallet connects with one later. The payout itself is not affected."
export const NO_TOKEN_NOTE =
  "This payout isn't saved to the airdrop history yet: the wallet didn't sign the confirmation message when it connected. It's kept in this browser and saved once this wallet connects and signs it. The payout itself is not affected."

export const PROOF_REFUSED_NOTE =
  "This payout isn't saved to the airdrop history yet: the server didn't accept this wallet's confirmation signature. It's kept in this browser and saved once this wallet disconnects, connects again and signs a new one. The payout itself is not affected."

type Entry = { token: string } | { unsupported: true; until: number }

const KEY = 'ada-drop:wallet-proofs:v1'

const storage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

const load = (): Record<string, Entry> => {
  try {
    const parsed = JSON.parse(storage()?.getItem(KEY) ?? '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

const save = (entries: Record<string, Entry>) => {
  try {
    storage()?.setItem(KEY, JSON.stringify(entries))
  } catch {
    // storage full or blocked: the wallet signs again next time
  }
}

const tokenLeft = (token: string, stakeKey: string, site: string, now: number): number => {
  const claim = decodeAirdropWriteToken(token)?.claim
  if (!claim || claim.creatorStakeKey !== stakeKey || claim.site !== site) return 0
  if (Date.parse(claim.issuedAt) > now + WRITE_TOKEN_MAX_FUTURE_MS) return 0
  return Math.max(0, airdropWriteTokenExpiry(claim) - now)
}

/** A CIP-30 reward address (hex, or already bech32) as a stake address; null if it isn't one. */
const rewardAddressToBech32 = (raw: string): string | null => {
  if (/^stake(_test)?1/.test(raw)) return raw
  if (!/^[0-9a-f]{58}$/i.test(raw)) return null
  const bytes = Uint8Array.from(raw.match(/../g)!.map((b) => parseInt(b, 16)))
  if (bytes[0] >> 4 !== 0xe && bytes[0] >> 4 !== 0xf) return null
  return bech32.encode((bytes[0] & 0x0f) === 1 ? 'stake' : 'stake_test', bech32.toWords(bytes), 1000)
}

const currentSite = () => (typeof location === 'undefined' ? '' : location.host)

export type WalletProofState = 'signed' | 'unsupported' | 'missing'

/**
 * Wallets that connected without a token on this page only (signData failed or didn't answer):
 * they are asked again on the next connect or reload, never kept that way for a day.
 */
const tokenlessThisPage = new Set<string>()
/** Wallets whose token the server refused on this page (#177), with its reason: the next connect signs again. */
const refusedThisPage = new Map<string, string>()

/** HTTP statuses that mean the server refused the token itself. */
const TOKEN_REFUSED = new Set([401, 403])

/** Whether `error` is the server refusing the write token (401 or 403), as opposed to an outage. */
export const isTokenRefusal = (error: unknown): error is AirdropRecordError => error instanceof AirdropRecordError && TOKEN_REFUSED.has(error.status)

/**
 * `signed`: a token with more than `minLifeMs` left. `unsupported`: the wallet connected without
 * one (it can't sign data, or failed to on this page). `missing`: none, or it expires within
 * `minLifeMs`: connect again.
 */
export const walletProofState = (stakeKey: string, { minLifeMs = 0, now = Date.now(), site = currentSite() } = {}): WalletProofState => {
  if (tokenlessThisPage.has(stakeKey)) return 'unsupported'
  const entry = load()[stakeKey]
  if (!entry) return 'missing'
  if ('unsupported' in entry) return entry.until > now ? 'unsupported' : 'missing'
  return tokenLeft(entry.token, stakeKey, site, now) > minLifeMs ? 'signed' : 'missing'
}

/** The stake key's live write token in this browser, or null. */
export const walletWriteToken = (stakeKey: string, now = Date.now(), site = currentSite()): string | null => {
  const entry = load()[stakeKey]
  return entry && 'token' in entry && tokenLeft(entry.token, stakeKey, site, now) > 0 ? entry.token : null
}

export const saveWalletProof = (stakeKey: string, token: string) => {
  tokenlessThisPage.delete(stakeKey)
  refusedThisPage.delete(stakeKey)
  save({ ...load(), [stakeKey]: { token } })
}

/** Whether `stakeKey` connected without signData at all (not just a failure on this page). */
export const walletHasNoSignData = (stakeKey: string, now = Date.now()): boolean => {
  const entry = load()[stakeKey]
  return !tokenlessThisPage.has(stakeKey) && !!entry && 'unsupported' in entry && entry.until > now
}

/** The wallet has no signData at all: it stays connected without a token until one would have expired. */
export const markWalletUnsupported = (stakeKey: string, now = Date.now()) =>
  save({ ...load(), [stakeKey]: { unsupported: true, until: now + WRITE_TOKEN_TTL_MS } })

export const forgetWalletProof = (stakeKey: string) => {
  tokenlessThisPage.delete(stakeKey)
  refusedThisPage.delete(stakeKey)
  const entries = load()
  if (!(stakeKey in entries)) return
  delete entries[stakeKey]
  save(entries)
}

/**
 * The server refused `token` (401 or 403, #177): it is forgotten if it is still this wallet's, so
 * the next connect signs a new one. Until then the wallet stays connected without a token on this
 * page (a payout running now isn't interrupted); its batches wait, kept in this browser.
 */
export const refuseWalletProof = (stakeKey: string, token: string, reason = 'The write token was refused') => {
  const entry = load()[stakeKey]
  if (!entry || !('token' in entry) || entry.token !== token) return
  forgetWalletProof(stakeKey)
  tokenlessThisPage.add(stakeKey)
  refusedThisPage.set(stakeKey, reason)
}

/** Why the server refused this wallet's token on this page, or null if it didn't. */
export const walletProofRefusal = (stakeKey: string): string | null => refusedThisPage.get(stakeKey) ?? null

export type DataSigningApi = {
  getRewardAddresses?: () => Promise<string[]>
  signData?: (address: string, payload: string) => Promise<WalletDataSignature>
}

/** `unsupported`: no signData at all. `failed`: an error that isn't a decline, or no answer in time. */
export type SignResult = { ok: true; token: string } | { ok: false; reason: 'declined' | 'unsupported' | 'failed' }

class Unsupported extends Error {}

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Unsupported('The wallet did not answer')), ms)
    promise.then(
      (value) => (clearTimeout(timer), resolve(value)),
      (error) => (clearTimeout(timer), reject(error)),
    )
  })

/** CIP-30 DataSignError code for a user who declined to sign. */
const USER_DECLINED = 3

/**
 * A decline by the user: CIP-30 DataSignError `UserDeclined` (code 3) only. Error text is never
 * read: any other error counts as a wallet that can't sign data.
 */
export const isDecline = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === USER_DECLINED

/**
 * Asks the wallet to sign the proof for `stakeKey` on `site`. Never throws: `declined` (the user
 * said no, or the wallet's account isn't `stakeKey`), `unsupported` (it has no signData), or
 * `failed` (another error, or no answer in time).
 */
export const signWalletProof = async (
  api: DataSigningApi | undefined,
  stakeKey: string,
  site: string,
  { now = Date.now(), timeoutMs = SIGN_DATA_TIMEOUT_MS }: { now?: number; timeoutMs?: number } = {},
): Promise<SignResult> => {
  if (typeof api?.signData !== 'function' || typeof api.getRewardAddresses !== 'function') return { ok: false, reason: 'unsupported' }
  try {
    const address = (await api.getRewardAddresses()).find((a) => rewardAddressToBech32(a) === stakeKey)
    if (!address) return { ok: false, reason: 'declined' }
    const token = await makeAirdropWriteToken({ site, creatorStakeKey: stakeKey }, (payload) => withTimeout(api.signData!(address, payload), timeoutMs), now)
    return { ok: true, token }
  } catch (error) {
    if (!(error instanceof Unsupported) && isDecline(error)) return { ok: false, reason: 'declined' }
    console.warn('The wallet could not sign the airdrop-history message; connecting without it:', error)
    return { ok: false, reason: 'failed' }
  }
}

/**
 * The step after a wallet is enabled: signs its proof unless it has one with an hour left. Returns
 * false when the user declined (the wallet must not stay connected); a wallet that can't sign data
 * connects without a token.
 */
export const confirmConnectedWallet = async (
  api: DataSigningApi | undefined,
  stakeKey: string,
  site: string,
  options?: { now?: number; timeoutMs?: number; checkToken?: (token: string) => Promise<unknown>; checkTimeoutMs?: number },
): Promise<boolean> => {
  // a token the server refused on this page is signed again on the next connect (unless another
  // tab saved a new one meanwhile: that one is used)
  if (refusedThisPage.has(stakeKey)) {
    refusedThisPage.delete(stakeKey)
    tokenlessThisPage.delete(stakeKey)
  }
  if (walletProofState(stakeKey, { minLifeMs: MIN_TOKEN_LIFE_MS, now: options?.now, site }) !== 'missing') return true
  const result = await signWalletProof(api, stakeKey, site, options)
  if (result.ok) {
    saveWalletProof(stakeKey, result.token)
    await checkNewToken(stakeKey, result.token, options?.checkToken, options?.checkTimeoutMs)
  } else if (result.reason === 'unsupported') markWalletUnsupported(stakeKey, options?.now)
  else if (result.reason === 'failed') tokenlessThisPage.add(stakeKey)
  return result.ok || result.reason !== 'declined'
}

const defaultCheckToken = (token: string) => checkAirdropWriteToken(token, { timeoutMs: TOKEN_CHECK_TIMEOUT_MS })

/**
 * Checks a new token with the server right after signing (#177), so a refusal shows now and not
 * after the payout. A refusal forgets it (see refuseWalletProof); anything else (offline, a server
 * error, no answer in time) keeps it: each history write checks it again.
 */
const checkNewToken = async (
  stakeKey: string,
  token: string,
  check: (token: string) => Promise<unknown> = defaultCheckToken,
  timeoutMs = TOKEN_CHECK_TIMEOUT_MS,
) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    // a request that never answers doesn't hold the connect: past the timeout it goes on unchecked
    await Promise.race([check(token), new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('The token check did not answer in time')), timeoutMs)))])
  } catch (error) {
    if (isTokenRefusal(error)) refuseWalletProof(stakeKey, token, error.message)
    else console.warn('Could not check the airdrop-history token with the server; keeping it:', error)
  } finally {
    clearTimeout(timer)
  }
}
