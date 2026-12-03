import { describe, expect, it, vi } from 'vitest'
import { isRateLimited, withRateLimitRetry } from './preprodProvider'

// What Mesh's parseHttpError throws for Demeter's empty-body 429
const mesh429 = JSON.stringify({ data: '', headers: { 'content-length': '0' }, status: 429 })
const mesh404 = JSON.stringify({ data: '', headers: {}, status: 404 })

describe('isRateLimited', () => {
  it('detects 429s in the shapes providers throw', () => {
    expect(isRateLimited(mesh429)).toBe(true)
    expect(isRateLimited(new Error(`Unknown Error: ${mesh429}`))).toBe(true)
    expect(isRateLimited({ response: { status: 429 } })).toBe(true)
  })

  it('ignores other errors', () => {
    expect(isRateLimited(mesh404)).toBe(false)
    expect(isRateLimited(new Error('boom'))).toBe(false)
    expect(isRateLimited({ status: 4290 })).toBe(false)
    expect(isRateLimited(undefined)).toBe(false)
  })
})

describe('withRateLimitRetry', () => {
  const noWait = () => Promise.resolve()

  it('retries rate-limited calls with `this` bound to the provider', async () => {
    const provider = {
      calls: 0,
      async fetchTxInfo(hash: string) {
        this.calls += 1
        if (this.calls < 3) throw mesh429
        return { hash, block: 'b' }
      },
    }
    const wrapped = withRateLimitRetry(provider, noWait)

    await expect(wrapped.fetchTxInfo('h')).resolves.toEqual({ hash: 'h', block: 'b' })
    expect(provider.calls).toBe(3)
  })

  it('passes other errors through without retrying', async () => {
    const fetchTxInfo = vi.fn().mockRejectedValue(mesh404)
    const wrapped = withRateLimitRetry({ fetchTxInfo }, noWait)

    await expect(wrapped.fetchTxInfo('h')).rejects.toBe(mesh404)
    expect(fetchTxInfo).toHaveBeenCalledTimes(1)
  })

  it('gives up after 5 retries', async () => {
    const fetchTxInfo = vi.fn().mockRejectedValue(mesh429)
    const wrapped = withRateLimitRetry({ fetchTxInfo }, noWait)

    await expect(wrapped.fetchTxInfo('h')).rejects.toBe(mesh429)
    expect(fetchTxInfo).toHaveBeenCalledTimes(6)
  })
})
