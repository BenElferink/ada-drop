import { beforeEach, describe, expect, it, vi } from 'vitest'

// Through the real request wrapper (requestWithRetry), so what txConfirmation sees is what the
// browser gets: axios errors turned into ApiRequestError with a status.
const get = vi.hoisted(() => vi.fn())
const sleep = vi.hoisted(() => vi.fn(() => Promise.resolve(true)))
vi.mock('axios', () => ({ default: { get } }))
vi.mock('@/functions/sleep', () => ({ sleep }))
vi.mock('./sleep', () => ({ sleep }))

const { txConfirmation } = await import('./txConfirmation')

const httpError = (status: number, data: unknown = '', headers: Record<string, string> = {}) =>
  Object.assign(new Error(`HTTP ${status}`), { response: { status, data, headers } })
/** Our route's 404 for a TX the chain API doesn't know yet (the text is never read). */
const notFound = (hash: string) => httpError(404, `The requested component has not been found. ${hash}`, { 'x-chain-not-found': '1' })

describe('txConfirmation', () => {
  let clock = 0
  const now = () => clock
  const wait = async (ms: number) => {
    clock += ms
  }

  beforeEach(() => {
    clock = 0
    get.mockReset()
    sleep.mockClear()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  it('waits while the TX is unknown, then returns once it is in a block', async () => {
    get.mockRejectedValueOnce(notFound('aa')).mockResolvedValueOnce({ data: { block: null } }).mockResolvedValueOnce({ data: { block: 'b1' } })
    await expect(txConfirmation('aa', { now, wait, settleMs: 0 })).resolves.toEqual({ block: 'b1' })
    expect(get).toHaveBeenCalledTimes(3)
  })

  it('returns as soon as the TX is in a block: no settle wait of its own (#156)', async () => {
    get.mockResolvedValueOnce({ data: { block: 'b1' } })
    await expect(txConfirmation('ab', { now, wait })).resolves.toEqual({ block: 'b1' })
    expect(clock).toBe(0)
  })

  it('gives up at the deadline for a TX that never lands', async () => {
    get.mockImplementation(async (uri: string) => {
      throw notFound(uri)
    })
    await expect(txConfirmation('bb', { now, wait, timeoutMs: 60_000, pollMs: 1000 })).rejects.toThrow(/Not in a block after 1 minutes\. Check bb/)
    expect(get.mock.calls.length).toBeGreaterThan(50)
    expect(get.mock.calls.length).toBeLessThan(70)
  })

  it('retries network errors, rate limits and server errors until it lands', async () => {
    get
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(httpError(500, { message: 'Internal' }))
      .mockRejectedValueOnce(httpError(504, 'Gateway timeout'))
      .mockResolvedValueOnce({ data: { block: 'b2' } })
    await expect(txConfirmation('dd', { now, wait, settleMs: 0 })).resolves.toEqual({ block: 'b2' })
  })

  it('names the last lookup error when it gives up', async () => {
    get.mockImplementation(async () => {
      throw httpError(500, { message: 'Bad gateway' })
    })
    await expect(txConfirmation('ee', { now, wait, timeoutMs: 10_000 })).rejects.toThrow(/last lookup error: Bad gateway\)\. Check ee/)
  })

  it('stops at once on a 400, decided by its status (read from an object body too)', async () => {
    get.mockRejectedValue(httpError(400, { message: 'Invalid hash' }))
    await expect(txConfirmation('cc', { now, wait })).rejects.toThrow('Invalid hash')
    expect(get).toHaveBeenCalledTimes(1)
    expect(clock).toBe(0)
  })

  it('a 404 without the chain marker (misrouted request) is not "not indexed yet": it stops at once', async () => {
    get.mockRejectedValue(httpError(404, 'This page could not be found'))
    await expect(txConfirmation('ff', { now, wait })).rejects.toThrow('This page could not be found')
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('a chain 404 whose text differs is still "not indexed yet" (Demeter answers with an empty body)', async () => {
    get.mockRejectedValueOnce(httpError(404, '', { 'x-chain-not-found': '1' })).mockResolvedValueOnce({ data: { block: 'b3' } })
    await expect(txConfirmation('gg', { now, wait, settleMs: 0 })).resolves.toEqual({ block: 'b3' })
  })
})
