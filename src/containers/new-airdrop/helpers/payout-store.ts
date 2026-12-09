/**
 * What a payout has sent, kept in this browser across a reload (#147), so running the same airdrop
 * again never pays a wallet twice:
 * - `paid`: recipients whose TX was submitted, and whether the service fee went out;
 * - `unresolvedTxs`: TXs whose submit failed but may still land (`runBatchedPayout` checks them first);
 * - `inFlight`: TXs handed to the wallet's submit whose outcome the page never saw (a reload in the
 *   middle of a submit or of the wait after a failed one). On restore they become unresolved TXs.
 *
 * Keyed by the token and the set of recipient stake keys; the wallet that paid is stored inside
 * (`payer`), so switching wallet account can't hide what was sent. A list that changed (a fresh
 * holder snapshot, an edited sheet) still finds a record of the same token that paid any of its
 * wallets (`findRelatedPayouts`).
 */
import * as Address from '@evolution-sdk/evolution/Address'
import * as Transaction from '@evolution-sdk/evolution/Transaction'
import * as TransactionHash from '@evolution-sdk/evolution/TransactionHash'
import * as Assets from '@evolution-sdk/evolution/Assets'
import type { PayoutRecipient, StakeKey } from '@/@types'
import { DEFAULT_EXPIRY_GRACE_MS, DEFAULT_TTL_SECONDS, type PaidRecipient, type UnresolvedPayoutTx } from '@/functions/payout'
import { txHashOfCbor } from '@/functions/payout/txMeasure'

export type PaidBatch = { txHash: string; recipients: { stakeKey: StakeKey; quantity: number }[] }

export type InFlightTx = { txHash: string; cbor: string; at: number }

export type SavedPayout = {
  v: 2
  savedAt: number
  /** Stake key of the wallet that paid (null until known). */
  payer: string | null
  paid: PaidRecipient[]
  devFeePaid: boolean
  unresolvedTxs: UnresolvedPayoutTx[]
  inFlight: InFlightTx[]
  /** The server-side airdrop record the paid TXs are recorded in. */
  airdropId: string | null
  /** Paid TXs the server couldn't record yet. */
  unrecorded: PaidBatch[]
  /**
   * Set when the payout finished or was started over: a tombstone, so a page opened before that
   * (another tab) can tell and won't pay it again. A page opened after it starts a new payout.
   */
  closed?: { id: string; at: number; reason: 'finished' | 'discarded' }
}

export type PayoutState = Omit<SavedPayout, 'v' | 'savedAt' | 'closed'>

const PREFIX = 'ada-drop:payout:v2:'
/** A payout left unfinished longer than this is forgotten. */
export const SAVED_PAYOUT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

/** FNV-1a, 2 × 32 bit: a short, stable id for a recipient set. */
const fingerprint = (text: string) => {
  let a = 0x811c9dc5
  let b = 0x01000193
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193) >>> 0
    b = Math.imul(b ^ c, 0x811c9dc5) >>> 0
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0')
}

const tokenPrefix = (tokenId: string) => `${PREFIX}${tokenId}:`

export const payoutStoreKey = (tokenId: string, recipients: readonly PayoutRecipient[]) =>
  `${tokenPrefix(tokenId)}${fingerprint([...new Set(recipients.map((r) => r.stakeKey))].sort().join(','))}`

export const emptyPayoutState = (): PayoutState => ({
  payer: null,
  paid: [],
  devFeePaid: false,
  unresolvedTxs: [],
  inFlight: [],
  airdropId: null,
  unrecorded: [],
})

/** Storage can be missing or blocked: then nothing is kept, and the page says so. */
const storage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export const isPayoutStorageAvailable = () => storage() !== null

export const loadSavedPayout = (key: string, now = Date.now()): SavedPayout | null => {
  try {
    const raw = storage()?.getItem(key)
    if (!raw) return null
    const saved = JSON.parse(raw) as SavedPayout
    if (saved?.v !== 2 || !Array.isArray(saved.paid)) return null
    if (now - saved.savedAt > SAVED_PAYOUT_MAX_AGE_MS) {
      storage()?.removeItem(key)
      return null
    }
    return { ...emptyPayoutState(), ...saved }
  } catch {
    return null
  }
}

/** Something worth keeping: anything sent, or anything that may still land. */
export const hasProgress = (s: Pick<PayoutState, 'paid' | 'devFeePaid' | 'unresolvedTxs' | 'inFlight'>) =>
  !!(s.paid.length || s.devFeePaid || s.unresolvedTxs.length || s.inFlight.length)

/** `saved`; `failed` when storage refused the write (quota); `unavailable` when there is none. */
export type SaveOutcome = 'saved' | 'failed' | 'unavailable'

/** Marks the payout finished or started over (see `SavedPayout.closed`); returns the tombstone's id. */
export const closeSavedPayout = (key: string, reason: 'finished' | 'discarded', now = Date.now()): string => {
  const id = `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  try {
    const saved: SavedPayout = { ...emptyPayoutState(), v: 2, savedAt: now, closed: { id, at: now, reason } }
    storage()?.setItem(key, JSON.stringify(saved))
  } catch {
    clearSavedPayout(key)
  }
  return id
}

/** The tombstones of this token's payouts, by key: what a page saw when it opened. */
export const closedPayouts = (tokenId: string, now = Date.now()): Map<string, string> => {
  const out = new Map<string, string>()
  const s = storage()
  if (!s) return out
  try {
    for (const key of keysOf(s, tokenPrefix(tokenId))) {
      const id = loadSavedPayout(key, now)?.closed?.id
      if (id) out.set(key, id)
    }
  } catch {
    // storage blocked mid-scan
  }
  return out
}

const keysOf = (s: Storage, prefix: string) => {
  const keys: string[] = []
  for (let i = 0; i < s.length; i += 1) {
    const k = s.key(i)
    if (k && k.startsWith(prefix)) keys.push(k)
  }
  return keys
}

export const saveSavedPayout = (key: string, data: PayoutState, now = Date.now()): SaveOutcome => {
  const s = storage()
  if (!s) return 'unavailable'
  try {
    const saved: SavedPayout = { ...data, v: 2, savedAt: now, closed: undefined }
    if (hasProgress(saved)) s.setItem(key, JSON.stringify(saved))
    // nothing to keep: leave a tombstone where there is one
    else if (!loadSavedPayout(key, now)?.closed) s.removeItem(key)
    return 'saved'
  } catch {
    return 'failed'
  }
}

export const clearSavedPayout = (key: string): void => {
  try {
    storage()?.removeItem(key)
  } catch {
    // nothing to clear
  }
}

const byKey = <T>(items: readonly T[], id: (t: T) => string) => new Map(items.map((t) => [id(t), t]))
const paidId = (p: PaidRecipient) => p.stakeKey
const txId = (t: { txHash: string }) => t.txHash

/** `mine` plus what `theirs` has that `base` didn't: entries another writer added since. */
const addForeign = <T>(mine: readonly T[], theirs: readonly T[], base: readonly T[], id: (t: T) => string) => {
  const have = byKey(mine, id)
  const known = byKey(base, id)
  const out = [...mine]
  for (const t of theirs) if (!have.has(id(t)) && !known.has(id(t))) out.push(t)
  return out
}

/**
 * Three-way merge for two writers of one key (two tabs, or a run still going after its modal
 * closed): keep this page's state, and add whatever the stored copy gained since this page last
 * read or wrote it (`base`). What this page removed on purpose (a TX found never to land) stays out.
 */
export const mergePayoutState = (mine: PayoutState, stored: PayoutState, base: PayoutState): PayoutState => {
  const paid = addForeign(mine.paid, stored.paid, base.paid, paidId)
  const paidHashes = new Set(paid.map((p) => p.txHash))
  const unresolvedTxs = addForeign(mine.unresolvedTxs, stored.unresolvedTxs, base.unresolvedTxs, txId).filter((u) => !paidHashes.has(u.txHash))
  const unresolvedHashes = new Set(unresolvedTxs.map((u) => u.txHash))
  // a field this page changed since `base` is its own; otherwise the stored one wins if set
  const pick = <T>(m: T, st: T, b: T) => (m !== b ? m : (st ?? m))
  return {
    payer: pick(mine.payer, stored.payer, base.payer),
    paid,
    devFeePaid: mine.devFeePaid || (stored.devFeePaid && !base.devFeePaid),
    unresolvedTxs,
    inFlight: addForeign(mine.inFlight, stored.inFlight, base.inFlight, txId).filter((t) => !paidHashes.has(t.txHash) && !unresolvedHashes.has(t.txHash)),
    airdropId: pick(mine.airdropId, stored.airdropId, base.airdropId),
    unrecorded: addForeign(mine.unrecorded, stored.unrecorded, base.unrecorded, txId),
  }
}

/** Union of two records of one payout (a list that changed): nothing either sent is forgotten. */
export const unionPayoutState = (a: PayoutState, b: PayoutState): PayoutState => mergePayoutState(a, b, emptyPayoutState())

/**
 * An in-flight TX as an unresolved one: its inputs, TTL and the recipients it pays (matched by
 * output address), so `runBatchedPayout` records it if it landed and never replans its recipients
 * before it expires. Null if it pays none of `recipients` and no service fee.
 * A creator who is on their own list can't be told apart from the change output: they count as
 * paid by it, which can underpay their own wallet but never pays anyone twice.
 */
export const inFlightToUnresolved = (
  tx: InFlightTx,
  recipients: readonly PayoutRecipient[],
  devFeeAddress: string | null,
  tokenId: string,
): UnresolvedPayoutTx | null => {
  const decoded = Transaction.fromCBORHex(tx.cbor)
  const byAddress = new Map(recipients.map((r) => [r.address, r]))
  const paid: UnresolvedPayoutTx['recipients'] = []
  let devFee = false
  for (const output of decoded.body.outputs) {
    let address: string
    try {
      address = Address.toBech32(output.address)
    } catch {
      continue
    }
    if (devFeeAddress && address === devFeeAddress) devFee = true
    const r = byAddress.get(address)
    if (r && !paid.some((p) => p.stakeKey === r.stakeKey)) {
      // ADA: what the output actually carries (the list may be rounded up later); tokens aren't rounded
      const quantity = tokenId === 'lovelace' ? Number(Assets.lovelaceOf(output.assets)) : r.payout
      paid.push({ stakeKey: r.stakeKey, quantity })
    }
  }
  if (!paid.length && !devFee) return null
  const ttl = decoded.body.ttl
  return {
    txHash: txHashOfCbor(tx.cbor),
    recipients: paid,
    inputs: decoded.body.inputs.map((i) => `${TransactionHash.toHex(i.transactionId)}#${Number(i.index)}`),
    devFee,
    ...(ttl !== undefined ? { ttlSlot: Number(ttl) } : {}),
    expiresAt: tx.at + DEFAULT_TTL_SECONDS * 1000,
  }
}

/** When an in-flight TX that can't be read stops being able to land (local clock, with the grace). */
const unreadableUntil = (tx: InFlightTx) => tx.at + DEFAULT_TTL_SECONDS * 1000 + DEFAULT_EXPIRY_GRACE_MS

/**
 * The state to resume from: what was paid, and every TX that may still land (unresolved, plus
 * in-flight ones not known to be paid). An in-flight TX that can't be read can't be checked:
 * `blockedUntil` holds the payout until it could no longer land.
 */
export const restorePayoutState = (saved: PayoutState, recipients: readonly PayoutRecipient[], devFeeAddress: string | null, tokenId: string) => {
  const paidHashes = new Set(saved.paid.map((p) => p.txHash))
  const unresolvedTxs = [...saved.unresolvedTxs]
  let blockedUntil = 0
  for (const tx of saved.inFlight) {
    if (paidHashes.has(tx.txHash) || unresolvedTxs.some((u) => u.txHash === tx.txHash)) continue
    try {
      const u = inFlightToUnresolved(tx, recipients, devFeeAddress, tokenId)
      if (u) unresolvedTxs.push(u)
    } catch {
      blockedUntil = Math.max(blockedUntil, unreadableUntil(tx))
    }
  }
  return {
    state: { ...saved, unresolvedTxs, inFlight: [] as InFlightTx[] },
    blockedUntil,
  }
}

/** Stake keys a saved payout paid, or may still pay (unresolved and in-flight TXs). */
const touchedStakeKeys = (saved: PayoutState, recipients: readonly PayoutRecipient[], devFeeAddress: string | null, tokenId: string) => {
  const keys = new Set<string>([...saved.paid.map((p) => p.stakeKey), ...saved.unresolvedTxs.flatMap((u) => u.recipients.map((r) => r.stakeKey))])
  let unreadable = false
  for (const tx of saved.inFlight) {
    try {
      inFlightToUnresolved(tx, recipients, devFeeAddress, tokenId)?.recipients.forEach((r) => keys.add(r.stakeKey))
    } catch {
      unreadable = true
    }
  }
  return { keys, unreadable }
}

/**
 * Other saved payouts of this token that paid, or may still pay, any wallet on this list: the same
 * airdrop with a list that changed since. Newest first.
 */
export const findRelatedPayouts = (
  tokenId: string,
  ownKey: string,
  recipients: readonly PayoutRecipient[],
  devFeeAddress: string | null,
  now = Date.now(),
): { key: string; saved: SavedPayout }[] => {
  const s = storage()
  if (!s) return []
  const prefix = tokenPrefix(tokenId)
  const listed = new Set(recipients.map((r) => r.stakeKey))
  const found: { key: string; saved: SavedPayout }[] = []
  try {
    for (const key of keysOf(s, prefix).filter((k) => k !== ownKey)) {
      const saved = loadSavedPayout(key, now)
      if (!saved || !hasProgress(saved)) continue
      const { keys: touched, unreadable } = touchedStakeKeys(saved, recipients, devFeeAddress, tokenId)
      if (unreadable || [...touched].some((k) => listed.has(k))) found.push({ key, saved })
    }
  } catch {
    // storage blocked mid-scan: what was found so far
  }
  return found.sort((a, b) => b.saved.savedAt - a.saved.savedAt)
}

/** An unresolved TX whose TTL (plus the grace) has passed can't land: `runBatchedPayout` drops it. */
export const isExpiredUnresolved = (u: UnresolvedPayoutTx, now = Date.now()) => now > u.expiresAt + DEFAULT_EXPIRY_GRACE_MS
