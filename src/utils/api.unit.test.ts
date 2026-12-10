import { beforeEach, describe, expect, it, vi } from 'vitest'

const get = vi.hoisted(() => vi.fn())
const sleep = vi.hoisted(() => vi.fn(() => Promise.resolve(true)))
vi.mock('axios', () => ({ default: { get } }))
vi.mock('@/functions/sleep', () => ({ sleep }))

import api from './api'
import { MAX_REQUEST_ATTEMPTS } from '@/functions/getWithRetry'

const ok = (data: unknown) => Promise.resolve({ data })
const httpError = (status: number, data = '', headers: Record<string, string> = {}) =>
  Promise.reject(Object.assign(new Error(`HTTP ${status}`), { response: { status, data, headers } }))
const networkError = () => Promise.reject(new Error('Network Error'))

const TX = '3d541f711f08cee682a1550a5fa2b518e027fef29b3e064a158d36dc4706b738'
const NOT_FOUND = `The requested component has not been found. ${TX}`

describe('api (through the real wrappers)', () => {
  beforeEach(() => {
    get.mockReset()
    sleep.mockClear()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  it('resolves on the first 200', async () => {
    get.mockImplementationOnce(() => ok({ transactionId: TX }))
    await expect(api.transaction.getData(TX)).resolves.toEqual({ transactionId: TX })
  })

  it('503 then 200: waits Retry-After, then resolves (and keeps the query options)', async () => {
    get.mockImplementationOnce(() => httpError(503, 'Chain API rate limit reached, retry shortly', { 'retry-after': '30' }))
    get.mockImplementationOnce(() => ok({ transactionId: TX }))

    await expect(api.transaction.getData(TX, { withUtxos: true })).resolves.toEqual({ transactionId: TX })
    expect(sleep).toHaveBeenCalledWith(30_000)
    expect(get).toHaveBeenNthCalledWith(2, expect.stringContaining('with_utxos=true'))
  })

  it('network error then 200: retries after 1 s and resolves', async () => {
    get.mockImplementationOnce(networkError).mockImplementationOnce(() => ok({ poolId: 'p', ticker: 'X' }))
    await expect(api.stakePool.getData('pool1x')).resolves.toEqual({ poolId: 'p', ticker: 'X' })
    expect(sleep).toHaveBeenCalledWith(1_000)
  })

  it('503 then 404: rejects with the exact text txConfirmation matches on', async () => {
    get.mockImplementationOnce(() => httpError(503, 'busy', { 'retry-after': '5' }))
    get.mockImplementationOnce(() => httpError(404, NOT_FOUND))

    await expect(api.transaction.getData(TX)).rejects.toBe(NOT_FOUND)
    expect(sleep).toHaveBeenCalledWith(5_000)
  })

  it.each([400, 404, 500, 504])('%i fails fast without retrying', async (status) => {
    get.mockImplementation(() => httpError(status, `failed ${status}`))
    await expect(api.token.getData('t')).rejects.toBe(`failed ${status}`)
    expect(get).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it(`gives up after ${MAX_REQUEST_ATTEMPTS} attempts when the API stays busy`, async () => {
    get.mockImplementation(() => httpError(503, 'Chain API rate limit reached, retry shortly'))

    await expect(api.wallet.getData('stake1x')).rejects.toBe('Chain API rate limit reached, retry shortly')
    expect(get).toHaveBeenCalledTimes(MAX_REQUEST_ATTEMPTS)
    expect(sleep).toHaveBeenCalledTimes(MAX_REQUEST_ATTEMPTS - 1)
    expect(sleep).toHaveBeenCalledWith(30_000)
  })

  it('gives up on endless network errors too', async () => {
    get.mockImplementation(networkError)
    await expect(api.epoch.getData()).rejects.toBe('Network Error')
    expect(get).toHaveBeenCalledTimes(MAX_REQUEST_ATTEMPTS)
  })
})

describe('every id in a path is URL-encoded (#181)', () => {
  it.each(['a/b', '../epochs/latest', 'a?b=1', 'a#b'])('%j stays one path segment on every route', async (id) => {
    get.mockReset()
    get.mockImplementation(() => ok({}))

    await api.wallet.getData(id)
    await api.policy.getData(id)
    await api.policy.getHolders(id, {})
    await api.token.getData(id)
    await api.token.getOwners(id)
    await api.stakePool.getData(id)
    await api.stakePool.getDelegators(id)
    await api.drep.getData(id)
    await api.drep.getDelegators(id)
    await api.transaction.getData(id)

    const e = encodeURIComponent(id)
    expect(get.mock.calls.map(([uri]) => uri)).toEqual([
      `/api/wallet/${e}`,
      `/api/policy/${e}`,
      `/api/policy/${e}/holders`,
      `/api/token/${e}`,
      `/api/token/${e}/owners`,
      `/api/pool/${e}`,
      `/api/pool/${e}/delegators`,
      `/api/drep/${e}`,
      `/api/drep/${e}/delegators`,
      `/api/transaction/${e}`,
    ])
  })
})
