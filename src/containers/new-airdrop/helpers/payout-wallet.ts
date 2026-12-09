import type { PayoutWallet, TxSignatureRequest } from '@/functions/payout'
import { txHashOfCbor } from '@/functions/payout/txMeasure'

export type PayoutWalletEvents = {
  /** The wallet was asked to sign `count` TXs (one approval each for `signTx`, one for all with CIP-103). */
  onSignRequest?: (count: number, bulk: boolean) => void
  /** The wallet answered with `count` witness sets (checked by the signer afterwards). */
  onSigned?: (count: number) => void
  /** About to hand a signed TX to the wallet's submit. Runs (and may persist it) before the submit starts. */
  onSubmit?: (txHash: string, cbor: string) => void
}

/**
 * The same wallet, reporting signing and submitting to the payout step (#147): the per-TX progress
 * and the in-flight record a reload resumes from. Calls go straight through, errors unchanged.
 */
export const observePayoutWallet = (api: PayoutWallet, events: PayoutWalletEvents): PayoutWallet => {
  const bulk =
    (fn: ((requests: readonly TxSignatureRequest[]) => Promise<readonly string[]>) | undefined, self: unknown) =>
    fn &&
    (async (requests: readonly TxSignatureRequest[]) => {
      events.onSignRequest?.(requests.length, true)
      const sets = await fn.call(self, requests)
      events.onSigned?.(Array.isArray(sets) ? sets.length : 0)
      return sets
    })

  const wrapped: PayoutWallet = {
    getUtxos: () => api.getUtxos(),
    getChangeAddress: () => api.getChangeAddress(),
    signTx: async (tx, partialSign) => {
      events.onSignRequest?.(1, false)
      const set = await api.signTx(tx, partialSign)
      events.onSigned?.(1)
      return set
    },
    submitTx: async (tx) => {
      events.onSubmit?.(txHashOfCbor(tx), tx)
      return api.submitTx(tx)
    },
  }
  const cip103 = bulk(api.cip103?.signTxs, api.cip103)
  if (cip103) wrapped.cip103 = { signTxs: cip103 }
  const experimental = bulk(api.experimental?.signTxs, api.experimental)
  if (experimental) wrapped.experimental = { signTxs: experimental }
  const direct = bulk(api.signTxs, api)
  if (direct) wrapped.signTxs = direct
  return wrapped
}
