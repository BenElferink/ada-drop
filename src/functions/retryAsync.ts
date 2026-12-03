import { sleep } from './sleep'

type RetryAsync = (err: any, retry: () => Promise<any>, reject: (msg: string) => void) => Promise<any>

/** Statuses that mean "busy, try again later": our API answers 503 when the chain API rate-limits. */
const RETRY_LATER_STATUSES = [429, 503]
const DEFAULT_RETRY_AFTER_SECONDS = 30

export const retryAsync: RetryAsync = async (err, retry, reject) => {
  console.warn('caught error', err)

  const status = err?.response?.status

  if ([400, 404, 500, 504].includes(status)) {
    return reject(err?.response?.data || err?.message || 'UNKNOWN ERROR')
  }

  if (RETRY_LATER_STATUSES.includes(status)) {
    const retryAfter = Number(err?.response?.headers?.['retry-after'])
    await sleep((retryAfter > 0 ? retryAfter : DEFAULT_RETRY_AFTER_SECONDS) * 1000)
  }

  return await retry()
}
