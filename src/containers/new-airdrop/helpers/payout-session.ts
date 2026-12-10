import type { PayoutRecipient } from '@/@types'
import {
  DEFAULT_EXPIRY_GRACE_MS,
  DEFAULT_TTL_SECONDS,
  type BatchSubmittedInfo,
  type PaidRecipient,
  type RunBatchedPayoutParams,
  type RunBatchedPayoutResult,
  type UnresolvedPayoutTx,
} from '@/functions/payout'
import {
  clearSavedPayout,
  closeSavedPayout,
  closedPayouts,
  emptyPayoutState,
  findRecentlyPaid,
  findRelatedPayouts,
  hasProgress,
  inFlightToUnresolved,
  inFlightUntil,
  isPayoutStorageAvailable,
  loadSavedPayout,
  mergePayoutState,
  restorePayoutState,
  saveSavedPayout,
  savedTouchedStakeKeys,
  unionPayoutState,
  type PaidBatch,
  type PayoutState,
  type RecentlyPaid,
  type SaveOutcome,
} from './payout-store'
import { keepPendingHistory } from './payout-history'
import { isUnderMin } from './payout-display'

export type PayoutSession = ReturnType<typeof createPayoutSession>

const clone = (s: PayoutState): PayoutState => JSON.parse(JSON.stringify(s)) as PayoutState

/**
 * Errors `onSubmit` throws before a TX goes to the wallet's submit carry `notSubmitted: true`: the
 * TX never left this page, so it can't land (the contract with `runBatchedPayout`, #156).
 */
abstract class PayoutNotSubmittedError extends Error {
  readonly notSubmitted = true
}

/** Another run finished or started over this payout (or a related one) since this page opened. */
export class PayoutClosedElsewhereError extends PayoutNotSubmittedError {
  constructor() {
    super(CLOSED_ELSEWHERE_MESSAGE)
    this.name = 'PayoutClosedElsewhereError'
  }
}

export const CLOSED_ELSEWHERE_MESSAGE =
  'Another run of this payout finished (or was started over) in another window or tab since this page opened, so nothing was sent. Reload this page: it then shows which wallets that run paid.'

export class PayoutNotSavedError extends PayoutNotSubmittedError {
  constructor() {
    super("This browser refused to save the payout's progress (its storage may be full), so the transaction was not sent. Free some space for this site, then Sign all again")
    this.name = 'PayoutNotSavedError'
  }
}

/** The TX pays a wallet another writer (a tab, or a run whose modal closed) paid or is paying. */
export class PayoutConflictError extends PayoutNotSubmittedError {
  constructor() {
    super('Another window or tab paid, or is paying, some of the wallets in this transaction, so it was not sent. Let that payout finish, then reload this page.')
    this.name = 'PayoutConflictError'
  }
}

/** The TX pays a wallet a payout that just finished paid, and the user hasn't chosen what to do. */
export class PayoutRepeatUnconfirmedError extends PayoutNotSubmittedError {
  constructor() {
    super('Some wallets in this transaction were paid by a payout of this token that just finished, so it was not sent. Choose whether to skip them or pay them again.')
    this.name = 'PayoutRepeatUnconfirmedError'
  }
}

/** This page's own TX can't be read back: after a reload nobody could tell whom it paid. */
export class PayoutTxUnreadableError extends PayoutNotSubmittedError {
  constructor() {
    super("This transaction can't be read back against the list, so it was not sent. Reload this page and try again.")
    this.name = 'PayoutTxUnreadableError'
  }
}

/**
 * The payout step's duplicate-pay state (#147): what `runBatchedPayout` is told was already paid,
 * updated as TXs go out and saved to this browser after every change, so a reload resumes it.
 * - Saved records of the same token that paid any wallet on this list are taken in (a list that
 *   changed since), and their keys retired once this one is saved. Not while another run of the
 *   token holds its run lock (`runLockHeld`): that run is still writing them (C1, #155).
 * - Every write merges what another writer of this key (another tab) added since.
 * - A TX about to go out is refused if it pays a wallet any saved payout of this token paid or may
 *   still pay, and (until the user chose) one a payout that just finished paid (`recentlyPaid`).
 */
export const createPayoutSession = ({
  key,
  tokenId,
  recipients,
  devFeeAddress,
  runLockHeld = false,
  now = Date.now,
}: {
  key: string
  tokenId: string
  recipients: readonly PayoutRecipient[]
  devFeeAddress: string | null
  /** Another run of this token holds its run lock (`isPayoutRunLocked`) as this page opens. */
  runLockHeld?: boolean
  now?: () => number
}) => {
  const own = loadSavedPayout(key, now())
  const related = runLockHeld ? [] : findRelatedPayouts(tokenId, key, recipients, devFeeAddress, now())
  /** Related records taken in, with the `savedAt` this page took them in at. */
  const pendingRetire = new Map(related.map((r) => [r.key, r.saved.savedAt]))
  /**
   * Related records are retired only once this page sends (or records) something, finishes or
   * starts over (its tombstone then keeps whom they paid): a page that only looked takes nothing.
   */
  let mayRetire = false
  /**
   * Deletes the related records taken in, unless one changed since (another writer without run
   * locks): that one stays, and with `takeIn` its news joins this page's state (saved next time).
   */
  const retire = (takeIn: boolean) => {
    for (const [k, seenAt] of [...pendingRetire]) {
      const current = loadSavedPayout(k, now())
      if (current && !current.closed && hasProgress(current) && current.savedAt > seenAt) {
        if (takeIn) {
          const found = restorePayoutState(current, recipients, devFeeAddress, tokenId, now())
          state = unionPayoutState(state, found.state)
          blockedUntil = Math.max(blockedUntil, found.blockedUntil)
          pendingRetire.set(k, current.savedAt)
        } else pendingRetire.delete(k)
        continue
      }
      clearSavedPayout(k)
      pendingRetire.delete(k)
    }
  }
  /** Tombstones that were there when this page opened (earlier, finished airdrops). */
  const seenClosed = closedPayouts(tokenId, now())
  let closedElsewhere = false
  const checkClosedElsewhere = () => {
    for (const [k, id] of closedPayouts(tokenId, now())) if (seenClosed.get(k) !== id) closedElsewhere = true
    return closedElsewhere
  }

  let loaded: PayoutState = own && hasProgress(own) ? own : emptyPayoutState()
  for (const r of related) loaded = unionPayoutState(loaded, r.saved)

  const restored = restorePayoutState(loaded, recipients, devFeeAddress, tokenId, now())
  let state: PayoutState = restored.state
  let blockedUntil = restored.blockedUntil
  /**
   * The TX that paid the service fee (for the receipt): saved with the payout, and kept here past
   * `finish`, so a receipt downloaded after Done, or after a reload, still names it.
   */
  let feeTxHash: string | null = state.devFeePaid ? (state.feeTxHash ?? null) : null
  const setFeeTxHash = (txHash: string | null) => {
    feeTxHash = txHash
    state.feeTxHash = txHash
  }
  /** Whom the payout paid when it finished, for the receipt (#176). */
  let finishedPaid: PaidRecipient[] = []
  /** Unresolved TXs handed to the run (`runParams`): `runBatchedPayout` settles those itself. */
  let handedToRun = new Set<string>()
  /** TXs this page's run saved, sent or confirmed since `runParams`: its result accounts for them. */
  let touchedByRun = new Set<string>()

  /** Wallets on this list a payout that finished lately paid; `ask` until the user chose. */
  const recentlyPaid: RecentlyPaid | null = (() => {
    const found = findRecentlyPaid(tokenId, recipients, now())
    if (!found) return null
    const paid = new Set(state.paid.map((p) => p.stakeKey))
    const left = found.paid.filter((p) => !paid.has(p.stakeKey))
    return left.length ? { ...found, paid: left } : null
  })()
  let repeatChoice: 'ask' | 'skip' | 'pay' = recentlyPaid ? 'ask' : 'pay'
  /** What this page last read from or wrote to its key: the base of the merge on the next write. */
  let base: PayoutState = clone(own ?? emptyPayoutState())
  let saveIssue: Exclude<SaveOutcome, 'saved'> | null = isPayoutStorageAvailable() ? null : 'unavailable'

  const resumedFrom = hasProgress(loaded) || blockedUntil
    ? {
        savedAt: Math.max(own?.savedAt ?? 0, ...related.map((r) => r.saved.savedAt)),
        paid: new Set(state.paid.map((p) => p.stakeKey)).size,
        /** Taken from a saved payout of another version of this list. */
        listChanged: related.length > 0,
      }
    : null

  const persist = (): SaveOutcome => {
    checkClosedElsewhere()
    const stored = loadSavedPayout(key, now())
    state = mergePayoutState(state, stored ?? emptyPayoutState(), base)
    const outcome = saveSavedPayout(key, state, now())
    if (outcome === 'saved') {
      base = clone(state)
      if (mayRetire) retire(true)
      saveIssue = null
    } else {
      saveIssue = outcome
    }
    return outcome
  }
  // in-flight TXs now count as unresolved, and related records are taken in: save that form
  if (resumedFrom) persist()

  /** The wallets a TX about to be sent pays; throws if it can't be decoded. */
  const stakeKeysOf = (cbor: string, change: string | undefined, fee: boolean) => {
    try {
      return new Set(inFlightToUnresolved({ txHash: '', cbor, at: now(), change, fee }, recipients, devFeeAddress, tokenId, { payer: state.payer })?.recipients.map((r) => r.stakeKey) ?? [])
    } catch {
      throw new PayoutTxUnreadableError()
    }
  }

  /** In-flight TXs kept from a restore (see `restorePayoutState`) that can no longer land. */
  const pruneInFlight = () => {
    state.inFlight = state.inFlight.filter((t) => now() <= inFlightUntil(t))
  }

  /**
   * Refuses a TX that pays a wallet already paid, in flight or maybe landing anywhere (this page's
   * state, or any saved payout of this token): with run locks this never happens; without them
   * (an old browser, an insecure context) two writers could otherwise both pay it (#155).
   */
  const checkNotPaidElsewhere = (txHash: string, pays: ReadonlySet<string>) => {
    const except = new Set([txHash, ...handedToRun])
    const touched = new Set<string>()
    for (const p of state.paid) if (p.txHash !== txHash) touched.add(p.stakeKey)
    for (const u of state.unresolvedTxs) if (!except.has(u.txHash)) u.recipients.forEach((r) => touched.add(r.stakeKey))
    for (const t of state.inFlight) {
      if (t.txHash === txHash) continue
      try {
        inFlightToUnresolved(t, recipients, devFeeAddress, tokenId, { payer: state.payer })?.recipients.forEach((r) => touched.add(r.stakeKey))
      } catch {
        throw new PayoutConflictError()
      }
    }
    const saved = savedTouchedStakeKeys(tokenId, recipients, devFeeAddress, except, now())
    if (saved.unreadable) throw new PayoutConflictError()
    saved.keys.forEach((k) => touched.add(k))
    for (const k of pays) if (touched.has(k)) throw new PayoutConflictError()
    if (repeatChoice === 'ask' && recentlyPaid?.paid.some((p) => pays.has(p.stakeKey))) throw new PayoutRepeatUnconfirmedError()
  }

  const unresolvedFor = (txHash: string): UnresolvedPayoutTx | null => {
    const known = state.unresolvedTxs.find((u) => u.txHash === txHash)
    if (known) return known
    const inFlight = state.inFlight.find((t) => t.txHash === txHash)
    if (!inFlight) return null
    try {
      return inFlightToUnresolved(inFlight, recipients, devFeeAddress, tokenId, { payer: state.payer })
    } catch {
      return null
    }
  }

  /**
   * Whom the tombstone keeps: the wallets paid, and those of a TX that may still land (sent while
   * the page was closed, or by another tab), so a page opened later asks before paying them (or
   * the fee) again (#175).
   */
  const paidOrMayLand = () => {
    const have = new Set(state.paid.map((p) => p.stakeKey))
    const mayLand: PaidRecipient[] = []
    for (const u of state.unresolvedTxs)
      for (const r of u.recipients)
        if (!have.has(r.stakeKey)) {
          have.add(r.stakeKey)
          mayLand.push({ stakeKey: r.stakeKey, txHash: u.txHash, quantity: r.quantity })
        }
    return { paid: [...state.paid, ...mayLand], devFeePaid: state.devFeePaid || state.unresolvedTxs.some((u) => u.devFee) }
  }

  const canDiscard = () =>
    (pruneInFlight(), !state.inFlight.length) &&
    now() > blockedUntil &&
    state.unresolvedTxs.every((u) => now() > u.expiresAt + DEFAULT_EXPIRY_GRACE_MS)

  return {
    /** Set when an unfinished payout was restored: when it was saved and how many wallets it paid. */
    resumedFrom,
    /**
     * An earlier TX this page can't read was being submitted: nothing can be paid before this time
     * (local clock), when it can no longer land. 0 when nothing blocks.
     */
    get blockedUntil() {
      return blockedUntil
    },
    isBlocked: () => now() < blockedUntil,
    get paid(): readonly PaidRecipient[] {
      return state.paid
    },
    get devFeePaid() {
      return state.devFeePaid
    },
    /** The TX the service fee went out in; null when not yet, or when it isn't known (an older record). */
    get feeTxHash() {
      return feeTxHash
    },
    get unresolvedTxs(): readonly UnresolvedPayoutTx[] {
      return state.unresolvedTxs
    },
    get airdropId() {
      return state.airdropId
    },
    get unrecorded(): readonly PaidBatch[] {
      return state.unrecorded
    },
    /**
     * The wallets rounded up to the minimum when a run of this payout started (#176); null when no
     * run sent anything yet (the list can still be rounded up).
     */
    get roundedUp(): readonly string[] | null {
      // a record saved before #176 keeps none: rounding up locks as it did then (once a wallet is paid)
      return hasProgress(state) ? (state.roundedUp ?? null) : null
    },
    /** What each paid wallet's TX carried, for the receipt: also after `finish` forgot the payout. */
    get receiptPaid(): readonly PaidRecipient[] {
      return state.paid.length ? state.paid : finishedPaid
    },
    /** The wallet (stake key) that sent this payout's TXs; null before anything was sent. */
    get payer() {
      return hasProgress(state) ? state.payer : null
    },
    /** `failed`: the last save was refused; `unavailable`: this browser keeps nothing. */
    get saveIssue() {
      return saveIssue
    },

    /**
     * The payout was finished or started over in another window since this page opened: running
     * it here would pay it again. Reloading opens it afresh.
     */
    get closedElsewhere() {
      return closedElsewhere
    },

    /**
     * Wallets on this list a payout of this token that finished lately paid (C1, #155): until the
     * user chose (`repeatChoice` is `ask`), no TX that pays one of them is sent.
     */
    recentlyPaid,
    get repeatChoice() {
      return repeatChoice
    },
    /** This continues that airdrop: count those wallets (and its service fee) as paid. */
    skipRecentlyPaid: () => {
      if (!recentlyPaid || repeatChoice !== 'ask') return
      const have = new Set(state.paid.map((p) => p.stakeKey))
      state.paid = [...state.paid, ...recentlyPaid.paid.filter((p) => !have.has(p.stakeKey)).map((p) => ({ ...p }))]
      state.devFeePaid ||= recentlyPaid.devFeePaid
      repeatChoice = 'skip'
      if (!checkClosedElsewhere()) persist()
    },
    /** A new airdrop to the same wallets: the user confirmed paying them again. */
    payRecentlyPaidAgain: () => {
      if (repeatChoice === 'ask') repeatChoice = 'pay'
    },

    /**
     * Before a run: take in what another tab saved to this key, and any saved payout of this token
     * that paid a wallet on this list since this page opened.
     */
    sync: () => {
      if (checkClosedElsewhere()) return
      pruneInFlight()
      for (const r of findRelatedPayouts(tokenId, key, recipients, devFeeAddress, now())) {
        const found = restorePayoutState(r.saved, recipients, devFeeAddress, tokenId, now())
        state = unionPayoutState(state, found.state)
        blockedUntil = Math.max(blockedUntil, found.blockedUntil)
        pendingRetire.set(r.key, r.saved.savedAt)
      }
      persist()
    },

    /**
     * A run starts with these rows: the list is final, its rounded-up wallets are kept (#176), with
     * those an earlier run (or another tab) saved: none of them is ever dropped.
     */
    setRoundedUp: (rows: readonly PayoutRecipient[]) => {
      const listed = new Map(recipients.map((r) => [r.stakeKey, r]))
      const chosen = rows
        .filter((row) => {
          const r = listed.get(row.stakeKey)
          return !!r && isUnderMin(r, tokenId) && !isUnderMin(row, tokenId)
        })
        .map((row) => row.stakeKey)
      state.roundedUp = [...new Set([...(state.roundedUp ?? []), ...chosen])]
    },

    /** The wallet about to pay; kept with the first TX it sends. */
    setPayer: (stakeKey: string) => {
      if (!hasProgress(state)) state.payer = stakeKey
    },

    /** Continue with another wallet than the one that started (the user confirmed it). */
    takeOverPayer: (stakeKey: string) => {
      // finished elsewhere: a stale page must not write over the tombstone (sends still are saved)
      if (checkClosedElsewhere()) return
      state.payer = stakeKey
      // the airdrop record belongs to the first wallet: the new one starts its own
      state.airdropId = null
      persist()
    },

    /** What `runBatchedPayout` (and the plan preview) is told about earlier progress. */
    runParams: (): Pick<RunBatchedPayoutParams, 'paidStakeKeys' | 'paidRecipients' | 'devFeePaid' | 'unresolvedTxs'> => {
      handedToRun = new Set(state.unresolvedTxs.map((u) => u.txHash))
      touchedByRun = new Set()
      return {
        paidStakeKeys: new Set(state.paid.map((p) => p.stakeKey)),
        paidRecipients: state.paid.map((p) => ({ ...p })),
        devFeePaid: state.devFeePaid,
        unresolvedTxs: state.unresolvedTxs.map((u) => ({ ...u, recipients: [...u.recipients] })),
      }
    },

    /**
     * Before a signed TX goes to the wallet's submit: checked against every saved payout of this
     * token, then saved first, so a reload can't lose it. If either fails, the TX isn't sent (the
     * error carries `notSubmitted`). `change`: the wallet's change address, kept with it.
     */
    /**
     * `runBatchedPayout`'s `onBeforeSubmit` (#156): the run's own account of the TX about to be
     * submitted (whom it pays by stake key, the fee, inputs, TTL) is checked like `onSubmit` and
     * saved first, so a reload restores exactly that. If either fails, the TX isn't sent.
     */
    onBeforeSubmit: (entry: UnresolvedPayoutTx) => {
      if (checkClosedElsewhere()) throw new PayoutClosedElsewhereError()
      pruneInFlight()
      checkNotPaidElsewhere(entry.txHash, new Set(entry.recipients.map((r) => r.stakeKey)))
      touchedByRun.add(entry.txHash)
      const saved = { ...entry, recipients: entry.recipients.map((r) => ({ ...r })), ...(entry.inputs ? { inputs: [...entry.inputs] } : {}) }
      const existing = state.inFlight.find((t) => t.txHash === entry.txHash)
      const before = existing ? { ...existing } : null
      if (existing) Object.assign(existing, { entry: saved, fee: entry.devFee })
      else state.inFlight.push({ txHash: entry.txHash, at: now(), fee: entry.devFee, entry: saved })
      mayRetire = true
      if (persist() === 'failed') {
        state.inFlight = before ? state.inFlight.map((t) => (t.txHash === entry.txHash ? before : t)) : state.inFlight.filter((t) => t.txHash !== entry.txHash)
        throw new PayoutNotSavedError()
      }
    },

    onSubmit: (txHash: string, cbor: string, change?: string) => {
      if (checkClosedElsewhere()) throw new PayoutClosedElsewhereError()
      pruneInFlight()
      // the run plans the fee (output 0) only while it is unpaid, and only once: it starts from this
      // page's devFeePaid, and a TX of it that lands reaches it here first (`onBatchSubmitted`)
      const entry = state.inFlight.find((t) => t.txHash === txHash)?.entry
      const fee =
        !!devFeeAddress &&
        !state.devFeePaid &&
        !state.inFlight.some((t) => t.txHash !== txHash && t.fee !== false) &&
        !state.unresolvedTxs.some((u) => u.txHash !== txHash && u.devFee)
      // the run's own account when `onBeforeSubmit` saved it (exact); else read from the CBOR
      checkNotPaidElsewhere(txHash, entry ? new Set(entry.recipients.map((r) => r.stakeKey)) : stakeKeysOf(cbor, change, fee))
      // saved by `onBeforeSubmit` already: that form is the exact one, and is kept, with the signed
      // bytes next to it (a resumed run may send them again, #175)
      const known = state.inFlight.find((t) => t.txHash === txHash)
      const before = known ? { ...known } : null
      touchedByRun.add(txHash)
      // the run's form carries the signed bytes already (kept once, not twice)
      if (known && !known.entry?.cbor) Object.assign(known, { cbor, ...(change ? { change } : {}) })
      else if (!known) state.inFlight.push({ txHash, cbor, at: now(), fee, ...(change ? { change } : {}) })
      // this page sends now: the related records it took in are retired once this is saved
      mayRetire = true
      if (persist() === 'failed') {
        state.inFlight = before ? state.inFlight.map((t) => (t.txHash === txHash ? before : t)) : state.inFlight.filter((t) => t.txHash !== txHash)
        throw new PayoutNotSavedError()
      }
    },

    /**
     * A TX went out. It isn't paid yet: until it is in a block (`onTxConfirmed`) it can drop out
     * of the mempool, so it is kept as a TX that may still land, with its signed bytes. A reload
     * before then checks it on chain, and sends it again if it can, instead of counting its
     * wallets as paid (#175).
     */
    onBatchSubmitted: (info: BatchSubmittedInfo) => {
      touchedByRun.add(info.txHash)
      const inFlight = state.inFlight.find((t) => t.txHash === info.txHash)
      const tx = unresolvedFor(info.txHash)
      const cbor = inFlight?.entry?.cbor ?? tx?.cbor
      const entry: UnresolvedPayoutTx = tx
        ? { ...tx, recipients: tx.recipients.map((r) => ({ ...r })), ...(cbor ? { cbor } : {}) }
        : {
            // a TX we can't read is assumed to carry the fee: a resumed run never pays it twice
            txHash: info.txHash,
            recipients: info.batchRecipients.map(({ stakeKey, quantity }) => ({ stakeKey, quantity })),
            devFee: true,
            expiresAt: (inFlight?.at ?? now()) + DEFAULT_TTL_SECONDS * 1000,
          }
      state.unresolvedTxs = [...state.unresolvedTxs.filter((u) => u.txHash !== info.txHash), entry]
      state.inFlight = state.inFlight.filter((t) => t.txHash !== info.txHash)
      mayRetire = true
      persist()
    },

    /** A TX is in a block: its wallets (and the fee, if it carried it) are paid for good. */
    onTxConfirmed: (txHash: string) => {
      touchedByRun.add(txHash)
      const tx = state.unresolvedTxs.find((u) => u.txHash === txHash)
      if (!tx) return
      if (tx.devFee && !state.devFeePaid) setFeeTxHash(txHash)
      state.devFeePaid ||= tx.devFee
      const have = new Set(state.paid.map((p) => p.stakeKey))
      state.paid = [...state.paid, ...tx.recipients.filter((r) => !have.has(r.stakeKey)).map((r) => ({ stakeKey: r.stakeKey, txHash, quantity: r.quantity }))]
      state.unresolvedTxs = state.unresolvedTxs.filter((u) => u.txHash !== txHash)
      state.inFlight = state.inFlight.filter((t) => t.txHash !== txHash)
      mayRetire = true
      persist()
    },

    /** The run's own account of what it sent and what may still land replaces the running one. */
    applyResult: (result: RunBatchedPayoutResult) => {
      // a TX that may not land (its confirmation failed or timed out) paid nobody yet: its wallets
      // are kept as unresolved instead, and paid again only if it never lands (#156, #158)
      const maybe = new Set(result.unresolvedTxs.map((u) => u.txHash))
      const sure = result.paidRecipients.filter((p) => !maybe.has(p.txHash))
      const have = new Set(sure.map((p) => p.stakeKey))
      // paid entries for wallets not on this list (a list that changed) stay
      state.paid = [...sure.map((p) => ({ ...p })), ...state.paid.filter((p) => !have.has(p.stakeKey) && !maybe.has(p.txHash))]
      // the run's own flag: it starts from this page's, and is false again while the TX that carried
      // the fee may not land (that TX, kept unresolved with `devFee`, keeps it from being planned twice)
      state.devFeePaid = result.devFeePaid
      if (feeTxHash && maybe.has(feeTxHash)) setFeeTxHash(null)
      // the run's TXs as it left them, with the signed bytes this page saved for them (#175); TXs
      // another writer sent meanwhile (no run locks) stay, so their wallets aren't planned again
      const fromRun = new Set([...handedToRun, ...touchedByRun, ...result.unresolvedTxs.map((u) => u.txHash), ...result.paidRecipients.map((p) => p.txHash)])
      const savedCbor = new Map([
        // only a run's own saved entry: a record read back from its bytes isn't known exactly
        ...state.inFlight.flatMap((t) => (t.entry?.cbor ? [[t.txHash, t.entry.cbor] as const] : [])),
        ...state.unresolvedTxs.flatMap((u) => (u.cbor ? [[u.txHash, u.cbor] as const] : [])),
      ])
      state.unresolvedTxs = [
        ...result.unresolvedTxs.map((u) => {
          const cbor = u.cbor ?? savedCbor.get(u.txHash)
          return { ...u, recipients: [...u.recipients], ...(cbor ? { cbor } : {}) }
        }),
        ...state.unresolvedTxs.filter((u) => !fromRun.has(u.txHash)),
      ]
      state.inFlight = state.inFlight.filter((t) => !fromRun.has(t.txHash))
      persist()
    },

    setAirdropId: (id: string | null) => {
      state.airdropId = id
      if (!checkClosedElsewhere()) persist()
    },

    setUnrecorded: (batches: readonly PaidBatch[]) => {
      state.unrecorded = batches.map((b) => ({ ...b, recipients: [...b.recipients] }))
      if (!checkClosedElsewhere()) persist()
    },

    /**
     * Every wallet is paid: forget it, so the same list can be airdropped again later. The tombstone
     * keeps whom it paid (a page opened later asks before paying them again), and history batches
     * not recorded yet are kept apart, to be retried on the next load (M4, #155).
     */
    finish: () => {
      keepPendingHistory(tokenId, state.unrecorded)
      finishedPaid = state.paid.map((p) => ({ ...p }))
      const paid = paidOrMayLand()
      state = emptyPayoutState()
      base = emptyPayoutState()
      seenClosed.set(key, closeSavedPayout(key, 'finished', now(), paid))
      retire(false)
    },

    /**
     * "Start over" on a restored payout: allowed only once nothing it sent can still land (local
     * clock, with the chain-indexer grace), so it can't pay a wallet twice.
     */
    canDiscard: () => canDiscard(),
    /**
     * "Start over" (call it holding the token's run lock): takes in what other writers saved first,
     * then re-checks `canDiscard`. None of these discard anything: `closed-elsewhere`, another run
     * finished it meanwhile; `busy`, something it sent may still land; `changed`, other writers
     * saved progress the user hasn't seen (it is shown now, and Start over can be asked again).
     */
    discard: (): 'discarded' | 'closed-elsewhere' | 'busy' | 'changed' => {
      if (checkClosedElsewhere()) return 'closed-elsewhere'
      pruneInFlight()
      const seen = JSON.stringify([state.paid, state.devFeePaid, state.unresolvedTxs, state.inFlight].map((x) => (Array.isArray(x) ? x.length : x)))
      for (const r of findRelatedPayouts(tokenId, key, recipients, devFeeAddress, now())) {
        const found = restorePayoutState(r.saved, recipients, devFeeAddress, tokenId, now())
        state = unionPayoutState(state, found.state)
        blockedUntil = Math.max(blockedUntil, found.blockedUntil)
        pendingRetire.set(r.key, r.saved.savedAt)
      }
      persist()
      if (!canDiscard()) return 'busy'
      if (JSON.stringify([state.paid, state.devFeePaid, state.unresolvedTxs, state.inFlight].map((x) => (Array.isArray(x) ? x.length : x))) !== seen) return 'changed'
      keepPendingHistory(tokenId, state.unrecorded, false)
      const paid = paidOrMayLand()
      state = emptyPayoutState()
      base = emptyPayoutState()
      // the tombstone keeps whom it paid (related records included): a page of any of those lists
      // opened later asks before paying them again
      seenClosed.set(key, closeSavedPayout(key, 'discarded', now(), paid))
      retire(false)
      return 'discarded'
    },
  }
}
