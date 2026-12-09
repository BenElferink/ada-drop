import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEMETER_BLOCKFROST_PREPROD_HOST,
  createPreprodProvider,
  fetchWithRateLimitRetry,
  rateLimitBackoffMs,
} from './preprodProvider'

const ours = new Set(['demeter.example'])
const res = (status: number) => new Response('', { status })
const noWait = () => Promise.resolve()

describe('rateLimitBackoffMs', () => {
  it('backs off 2, 4, 8, 16, 16 s', () => {
    expect([0, 1, 2, 3, 4].map(rateLimitBackoffMs)).toEqual([2000, 4000, 8000, 16000, 16000])
  })
})

describe('fetchWithRateLimitRetry', () => {
  it('retries a 429 from a listed host until it succeeds', async () => {
    const base = vi.fn<typeof fetch>().mockResolvedValueOnce(res(429)).mockResolvedValueOnce(res(429)).mockResolvedValue(res(200))
    const waits: number[] = []
    const f = fetchWithRateLimitRetry(base, ours, async (ms) => void waits.push(ms))

    expect((await f('https://demeter.example/api/v0/x')).status).toBe(200)
    expect(base).toHaveBeenCalledTimes(3)
    expect(waits).toEqual([2000, 4000])
  })

  it('retries a dropped connection but not an abort', async () => {
    const base = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(res(200))
    const f = fetchWithRateLimitRetry(base, ours, noWait)
    expect((await f('https://demeter.example/x')).status).toBe(200)

    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' })
    const aborted = fetchWithRateLimitRetry(vi.fn<typeof fetch>().mockRejectedValue(abort), ours, noWait)
    await expect(aborted('https://demeter.example/x')).rejects.toBe(abort)
  })

  it('passes other statuses through without retrying', async () => {
    const base = vi.fn<typeof fetch>().mockResolvedValue(res(404))
    const f = fetchWithRateLimitRetry(base, ours, noWait)

    expect((await f('https://demeter.example/x')).status).toBe(404)
    expect(base).toHaveBeenCalledTimes(1)
  })

  it('never retries other hosts', async () => {
    const base = vi.fn<typeof fetch>().mockResolvedValue(res(429))
    const f = fetchWithRateLimitRetry(base, ours, noWait)

    expect((await f('https://elsewhere.example/x')).status).toBe(429)
    expect(base).toHaveBeenCalledTimes(1)
  })

  it('gives up after 5 retries and returns the 429', async () => {
    const base = vi.fn<typeof fetch>().mockImplementation(async () => res(429))
    const f = fetchWithRateLimitRetry(base, ours, noWait)

    expect((await f(new URL('https://demeter.example/x'))).status).toBe(429)
    expect(base).toHaveBeenCalledTimes(6)
  })
})

describe('createPreprodProvider', () => {
  const realFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('is always the preprod chain (network id 0), on Koios by default', () => {
    const { provider, name } = createPreprodProvider({})
    expect(name).toBe('koios-preprod')
    expect(provider.chain).toMatchObject({ id: 0, networkMagic: 1 })
  })

  it('uses Demeter when BLOCKFROST_API_KEY_PREPROD is set, and retries only that host', async () => {
    const base = vi.fn<typeof fetch>().mockResolvedValueOnce(res(429)).mockResolvedValue(res(200))
    globalThis.fetch = base
    const { provider, name } = createPreprodProvider({ BLOCKFROST_API_KEY_PREPROD: 'preprodKey' })
    expect(name).toBe('demeter-blockfrost-preprod')
    expect(provider.chain.id).toBe(0)

    vi.useFakeTimers()
    try {
      const pending = globalThis.fetch(`https://preprodKey.${DEMETER_BLOCKFROST_PREPROD_HOST}/epochs/latest`)
      await vi.advanceTimersByTimeAsync(2_000)
      expect((await pending).status).toBe(200)
      expect(base).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
