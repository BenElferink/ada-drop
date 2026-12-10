import { bech32 } from 'bech32'
import type { PayoutWallet, TxSignatureRequest } from '@/functions/payout'
import { txHashOfCbor } from '@/functions/payout/txMeasure'
import { changeAddressToBech32 } from '@/functions/payout/runBatchedPayout'

export type PayoutWalletEvents = {
  /** The wallet was asked to sign `count` TXs (one approval each for `signTx`, one for all with CIP-103). */
  onSignRequest?: (count: number, bulk: boolean) => void
  /** The wallet answered with `count` witness sets (checked by the signer afterwards). */
  onSigned?: (count: number) => void
  /**
   * About to hand a signed TX to the wallet's submit, with the wallet's change address. Runs (and
   * may persist or refuse it) before the submit starts.
   */
  onSubmit?: (txHash: string, cbor: string, changeAddress: string) => void
}

/** Marks an error thrown before the wallet's submit: the TX never left this page (the contract with #156). */
const notSubmitted = (error: unknown) => {
  if (error && typeof error === 'object') {
    try {
      Object.assign(error, { notSubmitted: true })
      return error
    } catch {
      // frozen: wrapped below
    }
  }
  return Object.assign(new Error(error instanceof Error ? error.message : String(error), { cause: error }), { notSubmitted: true })
}

/**
 * The same wallet, reporting signing and submitting to the payout step (#147): the per-TX progress
 * and the in-flight record a reload resumes from. Calls go straight through, errors unchanged,
 * except that anything thrown before the wallet's submit carries `notSubmitted: true`.
 */
export const observePayoutWallet = (api: PayoutWallet, events: PayoutWalletEvents): PayoutWallet => {
  let change: Promise<string> | null = null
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
      try {
        if (events.onSubmit) {
          change ??= api.getChangeAddress().then(changeAddressToBech32)
          const changeAddress = await change.catch((error) => {
            change = null
            throw error
          })
          events.onSubmit(txHashOfCbor(tx), tx, changeAddress)
        }
      } catch (error) {
        throw notSubmitted(error)
      }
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

/**
 * A CIP-30 reward address (hex, or already bech32) as a bech32 stake address. Null when it isn't a
 * Shelley reward address (header 0xe_ key hash or 0xf_ script hash, 29 bytes).
 */
export const rewardAddressToBech32 = (raw: string): string | null => {
  if (/^stake(_test)?1/.test(raw)) return raw
  if (!/^[0-9a-f]{58}$/i.test(raw)) return null
  const bytes = Uint8Array.from(raw.match(/../g)!.map((b) => parseInt(b, 16)))
  const type = bytes[0] >> 4
  if (type !== 0xe && type !== 0xf) return null
  return bech32.encode((bytes[0] & 0x0f) === 1 ? 'stake' : 'stake_test', bech32.toWords(bytes), 1000)
}

/**
 * Whether the wallet signs for the account the page shows (M5, #158): an account switched inside
 * the wallet can keep the same API object while the page still names the old stake key.
 */
export const walletSignsFor = async (api: { getRewardAddresses?: () => Promise<string[]> }, stakeKey: string): Promise<boolean> => {
  if (!stakeKey || typeof api.getRewardAddresses !== 'function') return false
  const addresses = await api.getRewardAddresses()
  return Array.isArray(addresses) && addresses.some((a) => rewardAddressToBech32(a) === stakeKey)
}
