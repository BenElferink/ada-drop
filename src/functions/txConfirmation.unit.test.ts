import { beforeEach, describe, expect, it, vi } from 'vitest'

const getData = vi.fn()
vi.mock('@/utils/api', () => ({ default: { transaction: { getData: (hash: string) => getData(hash) } } }))

const { txConfirmation } = await import('./txConfirmation')

const notFound = (hash: string) => Object.assign(new Error('404'), { response: { data: `The requested component has not been found. ${hash}` } })

describe('txConfirmation', () => {
  let clock = 0
  const now = () => clock
  const wait = async (ms: number) => {
    clock += ms
  }

  beforeEach(() => {
    clock = 0
    getData.mockReset()
  })

  it('waits while the TX is unknown, then returns once it is in a block', async () => {
    getData.mockRejectedValueOnce(notFound('aa')).mockResolvedValueOnce({ block: null }).mockResolvedValueOnce({ block: 'b1' })
    await expect(txConfirmation('aa', { now, wait, settleMs: 0 })).resolves.toEqual({ block: 'b1' })
    expect(getData).toHaveBeenCalledTimes(3)
  })

  it('gives up at the deadline for a TX that never lands', async () => {
    getData.mockImplementation(async (hash: string) => {
      throw notFound(hash)
    })
    await expect(txConfirmation('bb', { now, wait, timeoutMs: 60_000, pollMs: 1000 })).rejects.toThrow(/Not in a block after 1 minutes\. Check bb/)
    expect(getData.mock.calls.length).toBeGreaterThan(50)
    expect(getData.mock.calls.length).toBeLessThan(70)
  })

  it('retries network errors, rate limits and server errors until it lands', async () => {
    getData
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(Object.assign(new Error('429'), { response: { status: 429, data: { message: 'Too many requests' } } }))
      .mockRejectedValueOnce(Object.assign(new Error('503'), { response: { status: 503, data: 'Service Unavailable' } }))
      .mockResolvedValueOnce({ block: 'b2' })
    await expect(txConfirmation('dd', { now, wait, settleMs: 0 })).resolves.toEqual({ block: 'b2' })
  })

  it('names the last lookup error when it gives up', async () => {
    getData.mockImplementation(async () => {
      throw Object.assign(new Error('502'), { response: { status: 502, data: { message: 'Bad gateway' } } })
    })
    await expect(txConfirmation('ee', { now, wait, timeoutMs: 10_000 })).rejects.toThrow(/last lookup error: Bad gateway\)\. Check ee/)
  })

  it('stops at once on any other lookup error, read from an object body too', async () => {
    getData.mockRejectedValueOnce(Object.assign(new Error('400'), { response: { status: 400, data: { message: 'Invalid hash' } } }))
    await expect(txConfirmation('cc', { now, wait })).rejects.toThrow('Invalid hash')
  })
})
