import { beforeEach, describe, expect, it, vi } from 'vitest'

const sleep = vi.hoisted(() => vi.fn(() => Promise.resolve(true)))
vi.mock('./sleep', () => ({ sleep }))

import { retryAsync } from './retryAsync'

const httpError = (status: number, data = '', headers: Record<string, string> = {}) => ({ response: { status, data, headers } })

describe('retryAsync', () => {
  beforeEach(() => {
    sleep.mockClear()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  it.each([400, 404, 500, 504])('rejects %i with the response body', async (status) => {
    const retry = vi.fn()
    const reject = vi.fn()
    await retryAsync(httpError(status, 'Token not found: x'), retry, reject)
    expect(reject).toHaveBeenCalledWith('Token not found: x')
    expect(retry).not.toHaveBeenCalled()
  })

  it('waits for Retry-After on 503 (chain API rate limited), then retries', async () => {
    const retry = vi.fn().mockResolvedValue('ok')
    await expect(retryAsync(httpError(503, 'busy', { 'retry-after': '30' }), retry, vi.fn())).resolves.toBe('ok')
    expect(sleep).toHaveBeenCalledWith(30_000)
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('waits 30 s on 429 without Retry-After', async () => {
    const retry = vi.fn().mockResolvedValue('ok')
    await retryAsync(httpError(429), retry, vi.fn())
    expect(sleep).toHaveBeenCalledWith(30_000)
  })

  it('retries network errors right away, as before', async () => {
    const retry = vi.fn().mockResolvedValue('ok')
    await retryAsync(new Error('Network Error'), retry, vi.fn())
    expect(sleep).not.toHaveBeenCalled()
    expect(retry).toHaveBeenCalledTimes(1)
  })
})
