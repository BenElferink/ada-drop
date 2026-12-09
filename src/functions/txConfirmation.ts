import api from '@/utils/api'
import { sleep } from './sleep'
import type { Transaction } from '@/@types'

export type TxConfirmationOptions = {
  /** Give up after this long without seeing the TX in a block (default 15 min). */
  timeoutMs?: number
  /** Between lookups while the TX isn't in a block yet (default 1 s). */
  pollMs?: number
  /** After the TX is in a block, so the next TX of a chain can spend its change (default 30 s). */
  settleMs?: number
  /** Clock and wait, for tests. */
  now?: () => number
  wait?: (ms: number) => Promise<unknown>
}

export const TX_CONFIRMATION_TIMEOUT_MS = 15 * 60 * 1000

const messageOf = (error: any): string => {
  const data = error?.response?.data
  if (typeof data === 'string' && data) return data
  if (data && typeof data === 'object') return typeof data.message === 'string' ? data.message : JSON.stringify(data)
  return error?.message || error?.toString() || 'UNKNOWN ERROR'
}

/** A lookup that may work on the next try: no response (network), rate limited, or a server error. */
const isTransient = (error: any) => {
  const status = error?.response?.status
  return status === undefined || status === 429 || status >= 500
}

/**
 * Waits until the TX is in a block. Not indexed yet, network blips, rate limits and server errors
 * are retried until `timeoutMs`; any other lookup error stops at once.
 */
export const txConfirmation = async (txHash: string, options: TxConfirmationOptions = {}): Promise<Transaction> => {
  const { timeoutMs = TX_CONFIRMATION_TIMEOUT_MS, pollMs = 1000, settleMs = 30_000, now = Date.now, wait = sleep } = options
  const deadline = now() + timeoutMs
  let lastError = ''

  for (;;) {
    try {
      const data = await api.transaction.getData(txHash)
      if (data.block) {
        // let the next TX of the chain see this one's change
        if (settleMs > 0) await wait(settleMs)
        return data
      }
    } catch (error: any) {
      const errMsg = messageOf(error)
      // not indexed yet: keep waiting
      if (errMsg !== `The requested component has not been found. ${txHash}`) {
        if (!isTransient(error)) throw new Error(errMsg)
        lastError = errMsg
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
