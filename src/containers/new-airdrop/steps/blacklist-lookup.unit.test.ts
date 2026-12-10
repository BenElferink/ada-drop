import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLatestLookup } from './blacklist-lookup'
import api from '@/utils/api'
import { getWithRetry } from '@/functions'

vi.mock('@/functions', async (importOriginal) => ({ ...(await importOriginal<object>()), getWithRetry: vi.fn(async () => ({})) }))

describe('createLatestLookup (#119)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('typing a wallet fires one lookup after the pause, not one per keystroke', async () => {
    const lookup = vi.fn(async (arr: string[]) => arr.map((s) => s.toUpperCase()))
    const onResult = vi.fn()
    const latest = createLatestLookup(lookup, onResult, 1000)

    for (const typed of ['s', 'st', 'sta', 'stake']) {
      latest.schedule([typed])
      await vi.advanceTimersByTimeAsync(200)
    }
    expect(lookup).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1000)
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(lookup).toHaveBeenCalledWith(['stake'])
    expect(onResult).toHaveBeenCalledTimes(1)
    expect(onResult).toHaveBeenCalledWith(['STAKE'], ['stake'])
  })

  it('drops a response that arrives after the input changed again', async () => {
    const pending: Record<string, (v: string) => void> = {}
    const lookup = vi.fn((arr: string[]) => new Promise<string>((resolve) => (pending[arr[0]] = resolve)))
    const onResult = vi.fn()
    const latest = createLatestLookup(lookup, onResult, 1000)

    latest.schedule(['old'])
    await vi.advanceTimersByTimeAsync(1000) // the 'old' lookup is now in flight
    latest.schedule(['new'])
    await vi.advanceTimersByTimeAsync(1000)

    pending.new('NEW')
    await vi.advanceTimersByTimeAsync(0)
    pending.old('OLD') // slow response for the earlier input
    await vi.advanceTimersByTimeAsync(0)

    expect(onResult).toHaveBeenCalledTimes(1)
    expect(onResult).toHaveBeenCalledWith('NEW', ['new'])
  })

  it('cancel() drops both a pending and an in-flight lookup', async () => {
    let resolveInFlight: (v: string) => void = () => {}
    const lookup = vi.fn(() => new Promise<string>((resolve) => (resolveInFlight = resolve)))
    const onResult = vi.fn()
    const latest = createLatestLookup(lookup, onResult, 1000)

    latest.schedule(['a'])
    await vi.advanceTimersByTimeAsync(1000)
    latest.cancel()
    resolveInFlight('A')
    await vi.advanceTimersByTimeAsync(0)

    latest.schedule(['b'])
    latest.cancel()
    await vi.advanceTimersByTimeAsync(2000)

    expect(lookup).toHaveBeenCalledTimes(1)
    expect(onResult).not.toHaveBeenCalled()
  })
})

describe('api path segments are URL-encoded (#119)', () => {
  it.each(['a/b', 'a?b=1', 'a#b', 'a%2F'])('wallet and token lookups for %j stay on their own route', async (entry) => {
    const get = vi.mocked(getWithRetry)
    get.mockClear()

    await api.wallet.getData(entry)
    await api.token.getData(entry)
    await api.token.getOwners(entry)

    const encoded = encodeURIComponent(entry)
    expect(get.mock.calls.map(([uri]) => uri)).toEqual([`/api/wallet/${encoded}`, `/api/token/${encoded}`, `/api/token/${encoded}/owners`])
    for (const [uri] of get.mock.calls) expect(uri).not.toMatch(/[?#]|\/b$/)
  })
})
