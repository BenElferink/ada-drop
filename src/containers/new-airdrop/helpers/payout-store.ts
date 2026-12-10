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
import { bech32 } from 'bech32'
import type { AirdropMethodCode, PayoutRecipient, StakeKey } from '@/@types'
import { DEFAULT_EXPIRY_GRACE_MS, DEFAULT_TTL_SECONDS, type PaidRecipient, type UnresolvedPayoutTx } from '@/functions/payout'
import { txHashOfCbor } from '@/functions/payout/txMeasure'
import { decodeShelleyAddress } from '@/functions/backend/decodeShelleyAddress'

export type PaidBatch = {
  txHash: string
  recipients: { stakeKey: StakeKey; quantity: number }[]
  /** The airdrop record it belongs in, and the wallet that paid it: a retry records it there (#155). */
  airdropId?: string | null
  creator?: string
  method?: AirdropMethodCode | null
  /** Saved at submit, not in a block yet: recorded once it is, dropped if it never lands (#178). */
  unconfirmed?: boolean
}

/**
 * `entry`: the run's own account of the TX (`onBeforeSubmit`, #156): whom it pays by stake key,
 * whether it carries the service fee, its inputs and TTL. Saved before the submit, and preferred
 * on restore; records saved before it (#155) are read from `cbor` instead (#158).
 * `change`: the paying wallet's change address, so a reload can tell change from a payment (#155).
 * `fee`: whether its output 0 is the service fee (the first TX sent while the fee is unpaid): the
 * service wallet may also be on the list, and the fee is never its payout (#155).
 */
export type InFlightTx = { txHash: string; cbor?: string; at: number; change?: string; fee?: boolean; entry?: UnresolvedPayoutTx }

/** What a finished payout paid, kept in its tombstone: a later page of this token asks before paying them again. */
export type ClosedPayout = {
  id: string
  at: number
  reason: 'finished' | 'discarded'
  paid?: PaidRecipient[]
  devFeePaid?: boolean
}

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
  /** The TX that paid the service fee, for the receipt (records saved before #158 have none). */
  feeTxHash?: string | null
  /**
   * The wallets the user rounded up to the minimum, set when a run started (the list is final from
   * then on, #176): with the list, the payouts the run sends. A reload pays them the same.
   */
  roundedUp?: string[] | null
  /**
   * Set when the payout finished or was started over: a tombstone, so a page opened before that
   * (another tab) can tell and won't pay it again. A page opened after it starts a new payout.
   */
  closed?: ClosedPayout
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
    const roundedUp = Array.isArray(saved.roundedUp) && saved.roundedUp.every((k) => typeof k === 'string') ? saved.roundedUp : null
    return { ...emptyPayoutState(), ...saved, roundedUp }
  } catch {
    return null
  }
}

/** Something worth keeping: anything sent, or anything that may still land. */
export const hasProgress = (s: Pick<PayoutState, 'paid' | 'devFeePaid' | 'unresolvedTxs' | 'inFlight'>) =>
  !!(s.paid.length || s.devFeePaid || s.unresolvedTxs.length || s.inFlight.length)

/** `saved`; `failed` when storage refused the write (quota); `unavailable` when there is none. */
export type SaveOutcome = 'saved' | 'failed' | 'unavailable'

/**
 * Marks the payout finished or started over (see `SavedPayout.closed`); returns the tombstone's id.
 * A finished payout keeps the wallets it paid (`paid`), for `findRecentlyPaid`.
 */
export const closeSavedPayout = (
  key: string,
  reason: 'finished' | 'discarded',
  now = Date.now(),
  paid: Pick<PayoutState, 'paid' | 'devFeePaid'> = { paid: [], devFeePaid: false },
): string => {
  const id = `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const closed: ClosedPayout = { id, at: now, reason, ...(paid.paid.length || paid.devFeePaid ? { paid: paid.paid, devFeePaid: paid.devFeePaid } : {}) }
  try {
    storage()?.setItem(key, JSON.stringify({ ...emptyPayoutState(), v: 2, savedAt: now, closed } satisfies SavedPayout))
  } catch {
    // full: at least the tombstone (a page opened before this one still refuses to pay again)
    try {
      storage()?.setItem(key, JSON.stringify({ ...emptyPayoutState(), v: 2, savedAt: now, closed: { id, at: now, reason } } satisfies SavedPayout))
    } catch {
      clearSavedPayout(key)
    }
  }
  return id
}

/** A payout that finished this recently and paid wallets on a list makes its page ask before paying them again. */
export const RECENTLY_PAID_MS = 10 * 24 * 60 * 60 * 1000

export type RecentlyPaid = {
  /** When the latest of those payouts finished. */
  at: number
  /** The wallets on this list they paid (one entry per stake key). */
  paid: PaidRecipient[]
  devFeePaid: boolean
}

/** Payouts of this token that finished in the last `RECENTLY_PAID_MS` and paid wallets on this list (C1, #155). */
export const findRecentlyPaid = (tokenId: string, recipients: readonly PayoutRecipient[], now = Date.now()): RecentlyPaid | null => {
  const s = storage()
  if (!s) return null
  const listed = new Set(recipients.map((r) => r.stakeKey))
  const paid = new Map<string, PaidRecipient>()
  let at = 0
  let devFeePaid = false
  try {
    for (const key of keysOf(s, tokenPrefix(tokenId))) {
      const closed = loadSavedPayout(key, now)?.closed
      // finished, or started over: what it paid was paid either way
      if (!closed || now - closed.at > RECENTLY_PAID_MS) continue
      const overlap = (closed.paid ?? []).filter((p) => listed.has(p.stakeKey))
      if (!overlap.length) continue
      for (const p of overlap) if (!paid.has(p.stakeKey)) paid.set(p.stakeKey, p)
      at = Math.max(at, closed.at)
      devFeePaid ||= !!closed.devFeePaid
    }
  } catch {
    // storage blocked mid-scan: what was found so far
  }
  return paid.size ? { at, paid: [...paid.values()], devFeePaid } : null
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
    feeTxHash: pick(mine.feeTxHash ?? null, stored.feeTxHash ?? null, base.feeTxHash ?? null),
    // every wallet either writer rounded up (each is capped at the minimum, see `withRoundUp`)
    roundedUp: mine.roundedUp || stored.roundedUp ? [...new Set([...(mine.roundedUp ?? []), ...(stored.roundedUp ?? [])])] : null,
    unrecorded: addForeign(mine.unrecorded, stored.unrecorded, base.unrecorded, txId),
  }
}

/** Union of two records of one payout (a list that changed): nothing either sent is forgotten. */
export const unionPayoutState = (a: PayoutState, b: PayoutState): PayoutState => mergePayoutState(a, b, emptyPayoutState())

/** Hex of an address's staking credential, or null (enterprise, Byron, or not an address). */
const stakeCredentialOfAddress = (address: string): string | null => {
  try {
    const cred = Address.fromBech32(address).stakingCredential
    return cred ? Buffer.from(cred.hash).toString('hex') : null
  } catch {
    return null
  }
}

/** Hex of a reward address's (`stake1…`) credential, or null. */
const stakeCredentialOfStakeKey = (stakeKey: string): string | null => {
  try {
    const bytes = bech32.fromWords(bech32.decode(stakeKey, 128).words)
    return bytes.length === 29 ? Buffer.from(bytes.slice(1)).toString('hex') : null
  } catch {
    return null
  }
}

/**
 * The list's wallets as `readInFlight` finds them in a TX's outputs: by staking credential (the
 * stake key's, and that of its listed address), else by full address. A rebuilt list can give a
 * wallet with several addresses another one (C2, #155): its stake key is the same.
 */
export const recipientMatcher = (recipients: readonly PayoutRecipient[]) => {
  const byCredential = new Map<string, PayoutRecipient>()
  const byAddress = new Map<string, PayoutRecipient>()
  for (const r of recipients) {
    for (const cred of [stakeCredentialOfStakeKey(r.stakeKey), stakeCredentialOfAddress(r.address)]) {
      if (cred && !byCredential.has(cred)) byCredential.set(cred, r)
    }
    if (!byAddress.has(r.address)) byAddress.set(r.address, r)
  }
  return (address: string): PayoutRecipient | undefined => {
    const cred = stakeCredentialOfAddress(address)
    return (cred ? byCredential.get(cred) : undefined) ?? byAddress.get(address)
  }
}

/**
 * What an in-flight TX pays, read against a list (throws only if it can't be decoded at all):
 * - `unresolved`: the TX as an unresolved one, with every wallet it pays and whether it carries the
 *   service fee (null if neither). The list's wallets are matched by stake credential, or address;
 *   a wallet that isn't on this list (it left it) is named by the stake key of its address, so the
 *   chain check records it as paid too and a list it comes back to won't pay it again (#155);
 * - `listed`: how many of those are on this list;
 * - `unknownOutputs`: outputs to an address with no stake key that isn't on the list.
 * Change is an output to the wallet's change address, or to any address of its stake credential or
 * of the payer's (the wallet may hand out another change address; records saved before #155 have
 * no change address). A creator on their own list isn't counted as paid by it: at worst they pay
 * themselves twice. The fee is output 0 of a TX that carries it (`fee`; records saved before it
 * was kept: output 0 to the fee address), and never counts as the service wallet's payout: that
 * wallet, when on the list, is paid only by an output of its own.
 */
export const readInFlight = (
  tx: InFlightTx,
  recipients: readonly PayoutRecipient[],
  devFeeAddress: string | null,
  tokenId: string,
  { match = recipientMatcher(recipients), payer = null }: { match?: ReturnType<typeof recipientMatcher>; payer?: string | null } = {},
): { unresolved: UnresolvedPayoutTx | null; listed: number; unknownOutputs: number } => {
  // the run's own account, saved before the submit: exact, whatever the list became since (#158)
  if (tx.entry) {
    const listedKeys = new Set(recipients.map((r) => r.stakeKey))
    // with the signed bytes, when they were saved at the submit: a resumed run can send them again (#175)
    const unresolved = { ...tx.entry, recipients: tx.entry.recipients.map((r) => ({ ...r })), ...(tx.cbor ? { cbor: tx.cbor } : {}) }
    return {
      unresolved: unresolved.recipients.length || unresolved.devFee ? unresolved : null,
      listed: unresolved.recipients.filter((r) => listedKeys.has(r.stakeKey)).length,
      unknownOutputs: 0,
    }
  }
  if (!tx.cbor) throw new Error('In-flight TX with neither its entry nor its CBOR')
  const decoded = Transaction.fromCBORHex(tx.cbor)
  const changeCredentials = new Set([tx.change ? stakeCredentialOfAddress(tx.change) : null, payer ? stakeCredentialOfStakeKey(payer) : null].filter((c): c is string => !!c))
  const paid: UnresolvedPayoutTx['recipients'] = []
  let devFee = false
  let listed = 0
  let unknownOutputs = 0
  const feeIndex = devFeeAddress && tx.fee !== false ? 0 : -1
  for (const [index, output] of decoded.body.outputs.entries()) {
    let address: string
    try {
      address = Address.toBech32(output.address)
    } catch {
      unknownOutputs += 1
      continue
    }
    if (index === feeIndex && address === devFeeAddress) {
      devFee = true
      continue
    }
    const credential = stakeCredentialOfAddress(address)
    if (address === tx.change || (credential && changeCredentials.has(credential))) continue
    // ADA: what the output actually carries (the list may be rounded up later); tokens aren't rounded
    const carried = () => (tokenId === 'lovelace' ? Assets.lovelaceOf(output.assets) : Assets.getUnits(output.assets).includes(tokenId) ? Assets.getByUnit(output.assets, tokenId) : 0n)
    const r = match(address)
    if (!r) {
      const stakeKey = decodeShelleyAddress(address)?.stakeAddress
      if (!stakeKey) unknownOutputs += 1
      else if (!paid.some((p) => p.stakeKey === stakeKey)) paid.push({ stakeKey: stakeKey as StakeKey, quantity: Number(carried()) })
      continue
    }
    if (!paid.some((p) => p.stakeKey === r.stakeKey)) {
      listed += 1
      paid.push({ stakeKey: r.stakeKey, quantity: tokenId === 'lovelace' ? Number(carried()) : r.payout })
    }
  }
  if (!paid.length && !devFee) return { unresolved: null, listed, unknownOutputs }
  const ttl = decoded.body.ttl
  return {
    unresolved: {
      txHash: txHashOfCbor(tx.cbor),
      recipients: paid,
      inputs: decoded.body.inputs.map((i) => `${TransactionHash.toHex(i.transactionId)}#${Number(i.index)}`),
      devFee,
      ...(ttl !== undefined ? { ttlSlot: Number(ttl) } : {}),
      expiresAt: tx.at + DEFAULT_TTL_SECONDS * 1000,
      // no signed bytes: whom it pays is read back here, not known exactly, so it is never sent
      // again (only a run's own saved entry is, #175)
    },
    listed,
    unknownOutputs,
  }
}

/** `readInFlight`'s unresolved TX: the list's wallets an in-flight TX pays (throws if it can't be decoded). */
export const inFlightToUnresolved = (
  tx: InFlightTx,
  recipients: readonly PayoutRecipient[],
  devFeeAddress: string | null,
  tokenId: string,
  opts?: Parameters<typeof readInFlight>[4],
): UnresolvedPayoutTx | null => readInFlight(tx, recipients, devFeeAddress, tokenId, opts).unresolved

/** When an in-flight TX stops being able to land (local clock, with the grace). */
export const inFlightUntil = (tx: InFlightTx) => tx.at + DEFAULT_TTL_SECONDS * 1000 + DEFAULT_EXPIRY_GRACE_MS

/**
 * The state to resume from: what was paid, and every TX that may still land (unresolved, plus
 * in-flight ones not known to be paid).
 * - An in-flight TX that pays any wallet (on this list or not) becomes unresolved:
 *   `runBatchedPayout` checks it on chain before paying anyone, and records whom it paid.
 * - One that can't be decoded, carries only the service fee, or pays only addresses with no stake
 *   key stays in flight (saved, so every reload or tab sees it) and holds the payout
 *   (`blockedUntil`) until it could no longer land (C2, #155).
 */
export const restorePayoutState = (saved: PayoutState, recipients: readonly PayoutRecipient[], devFeeAddress: string | null, tokenId: string, now = Date.now()) => {
  const paidHashes = new Set(saved.paid.map((p) => p.txHash))
  const unresolvedTxs = [...saved.unresolvedTxs]
  const kept: InFlightTx[] = []
  let blockedUntil = 0
  const match = recipientMatcher(recipients)
  for (const tx of saved.inFlight) {
    if (paidHashes.has(tx.txHash) || unresolvedTxs.some((u) => u.txHash === tx.txHash)) continue
    let read: ReturnType<typeof readInFlight> | null = null
    try {
      read = readInFlight(tx, recipients, devFeeAddress, tokenId, { match, payer: saved.payer })
    } catch {
      // can't be decoded: unknown whom it pays
    }
    if (read?.unresolved?.recipients.length) {
      unresolvedTxs.push(read.unresolved)
      continue
    }
    if (read && !read.unresolved && !read.unknownOutputs) continue // change only
    if (now > inFlightUntil(tx)) continue // can no longer land
    blockedUntil = Math.max(blockedUntil, inFlightUntil(tx))
    kept.push(tx)
  }
  return {
    state: { ...saved, unresolvedTxs, inFlight: kept },
    blockedUntil,
  }
}

/** Stake keys a saved payout paid, or may still pay (unresolved and in-flight TXs). */
const touchedStakeKeys = (saved: PayoutState, recipients: readonly PayoutRecipient[], devFeeAddress: string | null, tokenId: string) => {
  const keys = new Set<string>([...saved.paid.map((p) => p.stakeKey), ...saved.unresolvedTxs.flatMap((u) => u.recipients.map((r) => r.stakeKey))])
  let unreadable = false
  for (const tx of saved.inFlight) {
    try {
      readInFlight(tx, recipients, devFeeAddress, tokenId, { payer: saved.payer }).unresolved?.recipients.forEach((r) => keys.add(r.stakeKey))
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
      // only a payout that paid, or may pay, one of this list's wallets: another airdrop of the
      // token is left alone (a TX of it this page can't read holds the send: `savedTouchedStakeKeys`)
      const { keys: touched } = touchedStakeKeys(saved, recipients, devFeeAddress, tokenId)
      if ([...touched].some((k) => listed.has(k))) found.push({ key, saved })
    }
  } catch {
    // storage blocked mid-scan: what was found so far
  }
  return found.sort((a, b) => b.saved.savedAt - a.saved.savedAt)
}

/**
 * Stake keys any saved payout of this token (this one's key included) paid, or may still pay, by a
 * TX other than `exceptTxHashes`: what a TX about to be sent must not pay again. `unreadable` when
 * an in-flight TX there can't be read at all (it could pay anyone).
 */
export const savedTouchedStakeKeys = (
  tokenId: string,
  recipients: readonly PayoutRecipient[],
  devFeeAddress: string | null,
  exceptTxHashes: ReadonlySet<string>,
  now = Date.now(),
): { keys: Set<string>; unreadable: boolean } => {
  const keys = new Set<string>()
  let unreadable = false
  const s = storage()
  if (!s) return { keys, unreadable }
  const match = recipientMatcher(recipients)
  try {
    for (const key of keysOf(s, tokenPrefix(tokenId))) {
      const saved = loadSavedPayout(key, now)
      if (!saved) continue
      for (const p of saved.paid) if (!exceptTxHashes.has(p.txHash)) keys.add(p.stakeKey)
      for (const u of saved.unresolvedTxs) if (!exceptTxHashes.has(u.txHash)) u.recipients.forEach((r) => keys.add(r.stakeKey))
      for (const tx of saved.inFlight) {
        if (exceptTxHashes.has(tx.txHash)) continue
        try {
          inFlightToUnresolved(tx, recipients, devFeeAddress, tokenId, { match, payer: saved.payer })?.recipients.forEach((r) => keys.add(r.stakeKey))
        } catch {
          // could pay anyone, until it can no longer land
          if (now <= inFlightUntil(tx)) unreadable = true
        }
      }
    }
  } catch {
    // storage blocked mid-scan: what was found so far
  }
  return { keys, unreadable }
}

/** An unresolved TX whose TTL (plus the grace) has passed can't land: `runBatchedPayout` drops it. */
export const isExpiredUnresolved = (u: UnresolvedPayoutTx, now = Date.now()) => now > u.expiresAt + DEFAULT_EXPIRY_GRACE_MS
