import axios from 'axios'
import { sleep } from './sleep'

/** The request is wrong or the server failed for good: give up right away. */
const FAIL_FAST_STATUSES = [400, 404, 500, 501, 504]
/** Busy, try again later: our API answers 503 + Retry-After when the chain API rate-limits. */
const RETRY_LATER_STATUSES = [429, 503]
const DEFAULT_RETRY_AFTER_SECONDS = 30
const NETWORK_RETRY_DELAY_MS = 1_000
/** About 10 minutes of 503 waits (plus server time) before giving up. */
export const MAX_REQUEST_ATTEMPTS = 10

const errorText = (err: any): string => err?.response?.data || err?.message || 'UNKNOWN ERROR'

/** Milliseconds to wait before the next attempt, or null to give up. */
export const getRetryDelayMs = (err: any, attempt: number): number | null => {
  const status = err?.response?.status

  if (FAIL_FAST_STATUSES.includes(status) || attempt >= MAX_REQUEST_ATTEMPTS) return null

  if (RETRY_LATER_STATUSES.includes(status)) {
    const retryAfter = Number(err?.response?.headers?.['retry-after'])
    return (retryAfter > 0 ? retryAfter : DEFAULT_RETRY_AFTER_SECONDS) * 1000
  }

  // Network errors and other statuses
  return NETWORK_RETRY_DELAY_MS
}

/**
 * GET one of our API routes. Waits out 503/429 (Retry-After) and retries network errors, for at
 * most MAX_REQUEST_ATTEMPTS attempts. Rejects with the response text, which callers match on
 * (e.g. txConfirmation's "The requested component has not been found. <hash>").
 */
export const getWithRetry = async <T>(uri: string): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    try {
      const { data } = await axios.get<T>(uri)
      return data
    } catch (err) {
      console.warn('caught error', err)

      const delayMs = getRetryDelayMs(err, attempt)
      if (delayMs === null) return Promise.reject(errorText(err))

      await sleep(delayMs)
    }
  }
}
