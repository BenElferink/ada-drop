// #184: a not-yet-on-chain poll of /api/transaction/[id] answers 404 and logs nothing; other failures are still logged.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextApiRequest, NextApiResponse } from 'next'

const blockfrost = vi.hoisted(() => ({ txs: vi.fn(), txsUtxos: vi.fn() }))
vi.mock('@/utils/blockfrost', () => ({ default: blockfrost }))

import txRoute from '@/pages/api/transaction/[transaction_id]/index'

const call = async () => {
  const headers: Record<string, string> = {}
  const out = { status: 0, headers }
  const res = {
    setHeader: (k: string, v: string) => ((headers[k.toLowerCase()] = v), res),
    status: (s: number) => ((out.status = s), res),
    json: () => res,
    end: () => res,
  }
  await txRoute({ method: 'GET', query: { transaction_id: 'ab'.repeat(32) } } as unknown as NextApiRequest, res as unknown as NextApiResponse)
  return out
}

describe('transaction route logging', () => {
  let logged: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    logged.mockClear()
  })

  it('a TX not in a block yet: 404 with the chain-not-found header, nothing logged', async () => {
    blockfrost.txs.mockImplementation(async () => Promise.reject({ status_code: 404, error: 'Not Found', message: 'The requested component has not been found.' }))
    const out = await call()
    expect([out.status, out.headers['x-chain-not-found']]).toEqual([404, '1'])
    expect(logged).not.toHaveBeenCalled()
  })

  it('any other failure is still logged', async () => {
    blockfrost.txs.mockImplementation(async () => Promise.reject({ status_code: 500, error: 'Internal Server Error', message: 'boom' }))
    expect((await call()).status).toBe(500)
    expect(logged).toHaveBeenCalledTimes(1)
  })
})
