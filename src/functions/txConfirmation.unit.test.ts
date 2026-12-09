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

  it('stops at once on any other lookup error', async () => {
    getData.mockRejectedValueOnce(new Error('Blockfrost down'))
    await expect(txConfirmation('cc', { now, wait })).rejects.toThrow('Blockfrost down')
  })
})
