/**
 * What a payout has sent, kept in this browser across a reload (#147), so running the same airdrop
 * again never pays a wallet twice:
 * - `paid`: recipients whose TX was submitted, and whether the service fee went out;
 * - `unresolvedTxs`: TXs whose submit failed but may still land (`runBatchedPayout` checks them first);
 * - `inFlight`: TXs handed to the wallet's submit whose outcome the page never saw (a reload in the
 *   middle of a submit or of the wait after a failed one). On restore they become unresolved TXs.
 * Keyed by the paying wallet, the token and the set of recipient stake keys.
 */
import * as Address from '@evolution-sdk/evolution/Address'
import * as Transaction from '@evolution-sdk/evolution/Transaction'
import * as TransactionHash from '@evolution-sdk/evolution/TransactionHash'
import type { PayoutRecipient, StakeKey } from '@/@types'
import { DEFAULT_TTL_SECONDS, type PaidRecipient, type UnresolvedPayoutTx } from '@/functions/payout'
import { txHashOfCbor } from '@/functions/payout/txMeasure'

export type PaidBatch = { txHash: string; recipients: { stakeKey: StakeKey; quantity: number }[] }

export type InFlightTx = { txHash: string; cbor: string; at: number }

export type SavedPayout = {
  v: 1
  savedAt: number
  paid: PaidRecipient[]
  devFeePaid: boolean
  unresolvedTxs: UnresolvedPayoutTx[]
  inFlight: InFlightTx[]
  /** The server-side airdrop record the paid TXs are recorded in. */
  airdropId: string | null
  /** Paid TXs the server couldn't record yet. */
  unrecorded: PaidBatch[]
}

const PREFIX = 'ada-drop:payout:v1:'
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

export const payoutStoreKey = (creatorStakeKey: string, tokenId: string, recipients: readonly PayoutRecipient[]) =>
  `${PREFIX}${creatorStakeKey}:${tokenId}:${fingerprint([...new Set(recipients.map((r) => r.stakeKey))].sort().join(','))}`

export const emptySavedPayout = (): SavedPayout => ({
  v: 1,
  savedAt: 0,
  paid: [],
  devFeePaid: false,
  unresolvedTxs: [],
  inFlight: [],
  airdropId: null,
  unrecorded: [],
})

/** Storage can be missing or blocked: then nothing is kept (the payout itself still runs). */
const storage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export const loadSavedPayout = (key: string, now = Date.now()): SavedPayout | null => {
  try {
    const raw = storage()?.getItem(key)
    if (!raw) return null
    const saved = JSON.parse(raw) as SavedPayout
    if (saved?.v !== 1 || !Array.isArray(saved.paid)) return null
    if (now - saved.savedAt > SAVED_PAYOUT_MAX_AGE_MS) {
      storage()?.removeItem(key)
      return null
    }
    return { ...emptySavedPayout(), ...saved }
  } catch {
    return null
  }
}

/** Something worth keeping: anything sent, or anything that may still land. */
export const hasProgress = (s: SavedPayout) => !!(s.paid.length || s.devFeePaid || s.unresolvedTxs.length || s.inFlight.length)

export const saveSavedPayout = (key: string, data: Omit<SavedPayout, 'v' | 'savedAt'>, now = Date.now()): void => {
  try {
    const s = storage()
    if (!s) return
    const saved: SavedPayout = { ...data, v: 1, savedAt: now }
    if (hasProgress(saved)) s.setItem(key, JSON.stringify(saved))
    else s.removeItem(key)
  } catch {
    // not kept (quota, private mode)
  }
}

export const clearSavedPayout = (key: string): void => {
  try {
    storage()?.removeItem(key)
  } catch {
    // nothing to clear
  }
}

/**
 * An in-flight TX as an unresolved one: its inputs, TTL and the recipients it pays (matched by
 * output address), so `runBatchedPayout` records it if it landed and never replans its recipients
 * before it expires. Null if it pays none of `recipients` and no service fee.
 */
export const inFlightToUnresolved = (
  tx: InFlightTx,
  recipients: readonly PayoutRecipient[],
  devFeeAddress: string | null,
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
    if (r && !paid.some((p) => p.stakeKey === r.stakeKey)) paid.push({ stakeKey: r.stakeKey, quantity: r.payout })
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

/**
 * The state to resume from: what was paid, and every TX that may still land (unresolved, plus
 * in-flight ones not known to be paid).
 */
export const restoreSavedPayout = (saved: SavedPayout, recipients: readonly PayoutRecipient[], devFeeAddress: string | null) => {
  const paidHashes = new Set(saved.paid.map((p) => p.txHash))
  const unresolvedTxs = [...saved.unresolvedTxs]
  for (const tx of saved.inFlight) {
    if (paidHashes.has(tx.txHash) || unresolvedTxs.some((u) => u.txHash === tx.txHash)) continue
    try {
      const u = inFlightToUnresolved(tx, recipients, devFeeAddress)
      if (u) unresolvedTxs.push(u)
    } catch {
      // a TX we can't read can't be checked: keep it out rather than guess its recipients
    }
  }
  return {
    paid: saved.paid,
    paidStakeKeys: new Set(saved.paid.map((p) => p.stakeKey)),
    devFeePaid: saved.devFeePaid,
    unresolvedTxs,
    airdropId: saved.airdropId,
    unrecorded: saved.unrecorded,
  }
}
