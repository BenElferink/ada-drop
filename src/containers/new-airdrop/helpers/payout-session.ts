import type { PayoutRecipient } from '@/@types'
import {
  DEFAULT_EXPIRY_GRACE_MS,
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
  findRelatedPayouts,
  hasProgress,
  inFlightToUnresolved,
  isPayoutStorageAvailable,
  loadSavedPayout,
  mergePayoutState,
  restorePayoutState,
  saveSavedPayout,
  unionPayoutState,
  type PaidBatch,
  type PayoutState,
  type SaveOutcome,
} from './payout-store'

export type PayoutSession = ReturnType<typeof createPayoutSession>

const clone = (s: PayoutState): PayoutState => JSON.parse(JSON.stringify(s)) as PayoutState

/** Another page finished or started over this payout (or a related one) since this page opened. */
export class PayoutClosedElsewhereError extends Error {
  constructor() {
    super('This payout was finished or started over in another window since this page opened, so nothing was sent. Reload this page before paying again')
    this.name = 'PayoutClosedElsewhereError'
  }
}

export class PayoutNotSavedError extends Error {
  constructor() {
    super("This browser refused to save the payout's progress (its storage may be full), so the transaction was not sent. Free some space for this site, then Sign all again")
    this.name = 'PayoutNotSavedError'
  }
}

/**
 * The payout step's duplicate-pay state (#147): what `runBatchedPayout` is told was already paid,
 * updated as TXs go out and saved to this browser after every change, so a reload resumes it.
 * - Saved records of the same token that paid any wallet on this list are taken in (a list that
 *   changed since), and their keys retired once this one is saved.
 * - Every write merges what another writer of this key (another tab) added since.
 */
export const createPayoutSession = ({
  key,
  tokenId,
  recipients,
  devFeeAddress,
  now = Date.now,
}: {
  key: string
  tokenId: string
  recipients: readonly PayoutRecipient[]
  devFeeAddress: string | null
  now?: () => number
}) => {
  const own = loadSavedPayout(key, now())
  const related = findRelatedPayouts(tokenId, key, recipients, devFeeAddress, now())
  let pendingRetire = related.map((r) => r.key)
  /** Tombstones that were there when this page opened (earlier, finished airdrops). */
  const seenClosed = closedPayouts(tokenId, now())
  let closedElsewhere = false
  const checkClosedElsewhere = () => {
    for (const [k, id] of closedPayouts(tokenId, now())) if (seenClosed.get(k) !== id) closedElsewhere = true
    return closedElsewhere
  }

  let loaded: PayoutState = own && hasProgress(own) ? own : emptyPayoutState()
  for (const r of related) loaded = unionPayoutState(loaded, r.saved)

  const restored = restorePayoutState(loaded, recipients, devFeeAddress, tokenId)
  let state: PayoutState = restored.state
  let blockedUntil = restored.blockedUntil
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
      for (const k of pendingRetire) clearSavedPayout(k)
      pendingRetire = []
      saveIssue = null
    } else {
      saveIssue = outcome
    }
    return outcome
  }
  // in-flight TXs now count as unresolved, and related records are taken in: save that form
  if (resumedFrom) persist()

  const unresolvedFor = (txHash: string): UnresolvedPayoutTx | null => {
    const known = state.unresolvedTxs.find((u) => u.txHash === txHash)
    if (known) return known
    const inFlight = state.inFlight.find((t) => t.txHash === txHash)
    if (!inFlight) return null
    try {
      return inFlightToUnresolved(inFlight, recipients, devFeeAddress, tokenId)
    } catch {
      return null
    }
  }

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
    get unresolvedTxs(): readonly UnresolvedPayoutTx[] {
      return state.unresolvedTxs
    },
    get airdropId() {
      return state.airdropId
    },
    get unrecorded(): readonly PaidBatch[] {
      return state.unrecorded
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
     * Before a run: take in what another tab saved to this key, and any saved payout of this token
     * that paid a wallet on this list since this page opened.
     */
    sync: () => {
      if (checkClosedElsewhere()) return
      for (const r of findRelatedPayouts(tokenId, key, recipients, devFeeAddress, now())) {
        const found = restorePayoutState(r.saved, recipients, devFeeAddress, tokenId)
        state = unionPayoutState(state, found.state)
        blockedUntil = Math.max(blockedUntil, found.blockedUntil)
        if (!pendingRetire.includes(r.key)) pendingRetire.push(r.key)
      }
      persist()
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
    runParams: (): Pick<RunBatchedPayoutParams, 'paidStakeKeys' | 'paidRecipients' | 'devFeePaid' | 'unresolvedTxs'> => ({
      paidStakeKeys: new Set(state.paid.map((p) => p.stakeKey)),
      paidRecipients: state.paid.map((p) => ({ ...p })),
      devFeePaid: state.devFeePaid,
      unresolvedTxs: state.unresolvedTxs.map((u) => ({ ...u, recipients: [...u.recipients] })),
    }),

    /**
     * Before a signed TX goes to the wallet's submit: saved first, so a reload can't lose it. If
     * the browser refuses the save, the TX isn't sent (a reload would forget it).
     */
    onSubmit: (txHash: string, cbor: string) => {
      if (checkClosedElsewhere()) throw new PayoutClosedElsewhereError()
      if (!state.inFlight.some((t) => t.txHash === txHash)) state.inFlight.push({ txHash, cbor, at: now() })
      if (persist() === 'failed') {
        state.inFlight = state.inFlight.filter((t) => t.txHash !== txHash)
        throw new PayoutNotSavedError()
      }
    },

    onBatchSubmitted: (info: BatchSubmittedInfo) => {
      const tx = unresolvedFor(info.txHash)
      // a TX we can't read is assumed to carry the fee: a resumed run never pays it twice
      state.devFeePaid ||= tx ? tx.devFee : true
      const have = new Set(state.paid.map((p) => p.stakeKey))
      state.paid = [...state.paid, ...info.allPaidRecipients.filter((p) => !have.has(p.stakeKey)).map((p) => ({ ...p }))]
      state.inFlight = state.inFlight.filter((t) => t.txHash !== info.txHash)
      state.unresolvedTxs = state.unresolvedTxs.filter((u) => u.txHash !== info.txHash)
      persist()
    },

    /** The run's own account of what it sent and what may still land replaces the running one. */
    applyResult: (result: RunBatchedPayoutResult) => {
      const have = new Set(result.paidRecipients.map((p) => p.stakeKey))
      // paid entries for wallets not on this list (a list that changed) stay
      state.paid = [...result.paidRecipients.map((p) => ({ ...p })), ...state.paid.filter((p) => !have.has(p.stakeKey))]
      state.devFeePaid = state.devFeePaid || result.devFeePaid
      state.unresolvedTxs = result.unresolvedTxs.map((u) => ({ ...u, recipients: [...u.recipients] }))
      state.inFlight = []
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

    /** Every wallet is paid: forget it, so the same list can be airdropped again later. */
    finish: () => {
      state = emptyPayoutState()
      base = emptyPayoutState()
      seenClosed.set(key, closeSavedPayout(key, 'finished', now()))
      for (const k of pendingRetire) clearSavedPayout(k)
      pendingRetire = []
    },

    /**
     * "Start over" on a restored payout: allowed only once nothing it sent can still land (local
     * clock, with the chain-indexer grace), so it can't pay a wallet twice.
     */
    canDiscard: () =>
      !state.inFlight.length &&
      now() > blockedUntil &&
      state.unresolvedTxs.every((u) => now() > u.expiresAt + DEFAULT_EXPIRY_GRACE_MS),
    discard: () => {
      state = emptyPayoutState()
      base = emptyPayoutState()
      seenClosed.set(key, closeSavedPayout(key, 'discarded', now()))
      for (const k of pendingRetire) clearSavedPayout(k)
      pendingRetire = []
    },
  }
}
