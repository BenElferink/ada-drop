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
  emptySavedPayout,
  hasProgress,
  inFlightToUnresolved,
  loadSavedPayout,
  restoreSavedPayout,
  saveSavedPayout,
  type PaidBatch,
  type SavedPayout,
} from './payout-store'

type State = Omit<SavedPayout, 'v' | 'savedAt'>

export type PayoutSession = ReturnType<typeof createPayoutSession>

/**
 * The payout step's duplicate-pay state (#147): what `runBatchedPayout` is told was already paid,
 * updated as TXs go out and saved to this browser after every change, so a reload resumes it.
 * `key` null keeps it in memory only (no wallet connected yet).
 */
export const createPayoutSession = ({
  key,
  recipients,
  devFeeAddress,
  now = Date.now,
}: {
  key: string | null
  recipients: readonly PayoutRecipient[]
  devFeeAddress: string | null
  now?: () => number
}) => {
  const state: State = emptySavedPayout()
  let resumedFrom: { savedAt: number; paid: number } | null = null

  const saved = key ? loadSavedPayout(key, now()) : null
  if (saved && hasProgress(saved)) {
    const r = restoreSavedPayout(saved, recipients, devFeeAddress)
    Object.assign(state, { paid: r.paid, devFeePaid: r.devFeePaid, unresolvedTxs: r.unresolvedTxs, airdropId: r.airdropId, unrecorded: r.unrecorded })
    resumedFrom = { savedAt: saved.savedAt, paid: new Set(r.paid.map((p) => p.stakeKey)).size }
  }

  const persist = () => {
    if (key) saveSavedPayout(key, state, now())
  }
  // in-flight TXs now count as unresolved: save that form, so the next reload reads the same
  if (resumedFrom) persist()

  const unresolvedFor = (txHash: string): UnresolvedPayoutTx | null => {
    const known = state.unresolvedTxs.find((u) => u.txHash === txHash)
    if (known) return known
    const inFlight = state.inFlight.find((t) => t.txHash === txHash)
    if (!inFlight) return null
    try {
      return inFlightToUnresolved(inFlight, recipients, devFeeAddress)
    } catch {
      return null
    }
  }

  return {
    /** Set when an unfinished payout was restored: when it was saved and how many wallets it paid. */
    resumedFrom,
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

    /** What `runBatchedPayout` (and the plan preview) is told about earlier progress. */
    runParams: (): Pick<RunBatchedPayoutParams, 'paidStakeKeys' | 'paidRecipients' | 'devFeePaid' | 'unresolvedTxs'> => ({
      paidStakeKeys: new Set(state.paid.map((p) => p.stakeKey)),
      paidRecipients: state.paid.map((p) => ({ ...p })),
      devFeePaid: state.devFeePaid,
      unresolvedTxs: state.unresolvedTxs.map((u) => ({ ...u, recipients: [...u.recipients] })),
    }),

    /** Before a signed TX goes to the wallet's submit: saved first, so a reload can't lose it. */
    onSubmit: (txHash: string, cbor: string) => {
      if (!state.inFlight.some((t) => t.txHash === txHash)) state.inFlight.push({ txHash, cbor, at: now() })
      persist()
    },

    onBatchSubmitted: (info: BatchSubmittedInfo) => {
      const tx = unresolvedFor(info.txHash)
      // a TX we can't read is assumed to carry the fee: a resumed run never pays it twice
      state.devFeePaid ||= tx ? tx.devFee : true
      state.paid = info.allPaidRecipients.map((p) => ({ ...p }))
      state.inFlight = state.inFlight.filter((t) => t.txHash !== info.txHash)
      state.unresolvedTxs = state.unresolvedTxs.filter((u) => u.txHash !== info.txHash)
      persist()
    },

    /** The run's own account of what it sent and what may still land replaces the running one. */
    applyResult: (result: RunBatchedPayoutResult) => {
      state.paid = result.paidRecipients.map((p) => ({ ...p }))
      state.devFeePaid = result.devFeePaid
      state.unresolvedTxs = result.unresolvedTxs.map((u) => ({ ...u, recipients: [...u.recipients] }))
      state.inFlight = []
      persist()
    },

    setAirdropId: (id: string | null) => {
      state.airdropId = id
      persist()
    },

    setUnrecorded: (batches: readonly PaidBatch[]) => {
      state.unrecorded = batches.map((b) => ({ ...b, recipients: [...b.recipients] }))
      persist()
    },

    /** Every wallet is paid: forget it, so the same list can be airdropped again later. */
    finish: () => {
      Object.assign(state, emptySavedPayout())
      if (key) clearSavedPayout(key)
    },

    /**
     * "Start over" on a restored payout: allowed only once nothing it sent can still land (local
     * clock, with the chain-indexer grace), so it can't pay a wallet twice.
     */
    canDiscard: () => !state.inFlight.length && state.unresolvedTxs.every((u) => now() > u.expiresAt + DEFAULT_EXPIRY_GRACE_MS),
    discard: () => {
      Object.assign(state, emptySavedPayout())
      if (key) clearSavedPayout(key)
    },
  }
}
