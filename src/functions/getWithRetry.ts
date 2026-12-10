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
/** Our routes set it (to `1`) on a 404 that is the chain API's own "not found" (see chainError.ts). */
const CHAIN_NOT_FOUND_HEADER = 'x-chain-not-found'

const errorText = (err: any): string => {
  const data = err?.response?.data
  if (typeof data === 'string' && data) return data
  if (data && typeof data === 'object') return typeof data.message === 'string' ? data.message : JSON.stringify(data)
  return err?.message || 'UNKNOWN ERROR'
}

/**
 * A failed API request, decided on by its HTTP `status` (undefined: no response, e.g. offline),
 * never its text. `chainNotFound`: a 404 our route marked as the chain API's own "not found".
 */
export class ApiRequestError extends Error {
  readonly status?: number
  readonly chainNotFound: boolean
  constructor(readonly text: string, status: number | undefined, chainNotFound: boolean, readonly cause?: unknown) {
    super(text)
    this.name = 'ApiRequestError'
    this.status = status
    this.chainNotFound = chainNotFound
  }
}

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
 * most MAX_REQUEST_ATTEMPTS attempts. Rejects with an `ApiRequestError` carrying the status.
 */
export const requestWithRetry = async <T>(uri: string): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    try {
      const { data } = await axios.get<T>(uri)
      return data
    } catch (err) {
      console.warn('caught error', err)

      const delayMs = getRetryDelayMs(err, attempt)
      if (delayMs === null) {
        const response = (err as { response?: { status?: unknown; headers?: Record<string, unknown> } } | null)?.response
        const status = typeof response?.status === 'number' ? response.status : undefined
        const chainNotFound = status === 404 && String(response?.headers?.[CHAIN_NOT_FOUND_HEADER] ?? '') === '1'
        throw new ApiRequestError(errorText(err), status, chainNotFound, err)
      }

      await sleep(delayMs)
    }
  }
}

/**
 * `requestWithRetry` for callers that show the error: rejects with the response text (a string).
 * Code that decides on a failure uses `requestWithRetry` and its status instead.
 */
export const getWithRetry = <T>(uri: string): Promise<T> =>
  requestWithRetry<T>(uri).catch((err) => Promise.reject(err instanceof ApiRequestError ? err.text : err))
