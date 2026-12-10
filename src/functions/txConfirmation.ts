import { ApiRequestError, requestWithRetry } from './getWithRetry'
import { sleep } from './sleep'
import type { Transaction } from '@/@types'

export type TxConfirmationOptions = {
  /** Give up after this long without seeing the TX in a block (default 15 min). */
  timeoutMs?: number
  /** Between lookups while the TX isn't in a block yet (default 1 s). */
  pollMs?: number
  /**
   * Wait after the TX is in a block (default 0). The payout waits once before its next plan or
   * retry instead (`runBatchedPayout`'s `chainSettleMs`), not after every TX.
   */
  settleMs?: number
  /** Clock and wait, for tests. */
  now?: () => number
  wait?: (ms: number) => Promise<unknown>
}

export const TX_CONFIRMATION_TIMEOUT_MS = 15 * 60 * 1000

/** A lookup that may work on the next try: no response (network), rate limited, or a server error. */
const isTransient = (status: number | undefined) => status === undefined || status === 429 || status >= 500

/**
 * Waits until the TX is in a block. Decided by HTTP status, never by message text:
 * - 404 marked by our route as the chain's "not found": not indexed yet, keep waiting;
 * - network errors, 429 and 5xx: retried until `timeoutMs`;
 * - anything else (400, an unmarked 404 from a misrouted request, …) stops at once.
 */
export const txConfirmation = async (txHash: string, options: TxConfirmationOptions = {}): Promise<Transaction> => {
  const { timeoutMs = TX_CONFIRMATION_TIMEOUT_MS, pollMs = 1000, settleMs = 0, now = Date.now, wait = sleep } = options
  const deadline = now() + timeoutMs
  let lastError = ''

  for (;;) {
    try {
      const data = await requestWithRetry<Transaction>(`/api/transaction/${encodeURIComponent(txHash)}`)
      if (data.block) {
        if (settleMs > 0) await wait(settleMs)
        return data
      }
    } catch (error) {
      const status = error instanceof ApiRequestError ? error.status : undefined
      const text = error instanceof ApiRequestError ? error.text : (error as Error)?.message || String(error)
      const notIndexedYet = error instanceof ApiRequestError && error.chainNotFound
      if (!notIndexedYet) {
        if (!isTransient(status)) throw new Error(text)
        lastError = text
      }
    }

    if (now() >= deadline) {
      throw new Error(
        `Not in a block after ${Math.round(timeoutMs / 60_000)} minutes${lastError ? ` (last lookup error: ${lastError})` : ''}. Check ${txHash} on an explorer before continuing.`,
      )
    }
    await wait(pollMs)
  }
}
