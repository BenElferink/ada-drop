import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextApiRequest, NextApiResponse } from 'next'

const chain = vi.hoisted(() => ({ txsUtxos: vi.fn(), txs: vi.fn(), epochsLatestParameters: vi.fn() }))
vi.mock('@/utils/blockfrost', () => ({ default: chain }))

import utxoRoute from '@/pages/api/utxo/[tx_hash]/[output_index]'
import txRoute from '@/pages/api/transaction/[transaction_id]/index'
import paramsRoute from '@/pages/api/protocol-params/index'

const HASH = 'ab'.repeat(32)

const call = async (handler: (req: NextApiRequest, res: NextApiResponse) => unknown, query: Record<string, string>) => {
  const headers: Record<string, string> = {}
  const out = { status: 0, body: undefined as unknown, headers }
  const res = {
    setHeader: (k: string, v: string) => (headers[k.toLowerCase()] = v),
    status: (s: number) => ((out.status = s), res),
    json: (b: unknown) => ((out.body = b), res),
    end: (b?: unknown) => ((out.body = b), res),
  }
  await handler({ method: 'GET', query } as unknown as NextApiRequest, res as unknown as NextApiResponse)
  return out
}

const notFound = { status_code: 404, error: 'Not Found', message: 'The requested component has not been found.' }

describe('chain routes the payout decides on (#156)', () => {
  beforeEach(() => {
    chain.txsUtxos.mockReset()
    chain.txs.mockReset()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('utxo: unspent and spent outputs, uncached', async () => {
    chain.txsUtxos.mockResolvedValue({ outputs: [{ output_index: 0, consumed_by_tx: null }, { output_index: 1, consumed_by_tx: 'cd'.repeat(32) }] })
    const unspent = await call(utxoRoute as never, { tx_hash: HASH, output_index: '0' })
    expect([unspent.status, unspent.body, unspent.headers['cache-control']]).toEqual([200, { spentBy: null }, 'no-store'])
    const spent = await call(utxoRoute as never, { tx_hash: HASH, output_index: '1' })
    expect([spent.status, spent.body]).toEqual([200, { spentBy: 'cd'.repeat(32) }])
  })

  it('utxo: a TX the chain API does not know is a marked 404; a backend that omits the field is not "unspent"', async () => {
    chain.txsUtxos.mockRejectedValue(notFound)
    const missing = await call(utxoRoute as never, { tx_hash: HASH, output_index: '0' })
    expect([missing.status, missing.headers['x-chain-not-found']]).toEqual([404, '1'])

    chain.txsUtxos.mockReset().mockResolvedValue({ outputs: [{ output_index: 0 }] })
    const unknown = await call(utxoRoute as never, { tx_hash: HASH, output_index: '0' })
    expect(unknown.status).toBe(502)
  })

  it('utxo: malformed references are refused before any chain call', async () => {
    const bad = await call(utxoRoute as never, { tx_hash: 'xyz', output_index: '0' })
    expect(bad.status).toBe(400)
    expect(chain.txsUtxos).not.toHaveBeenCalled()
  })

  it('protocol-params: never cached, and carries the max block size (#156)', async () => {
    chain.epochsLatestParameters.mockResolvedValue({
      max_tx_size: 16384, max_val_size: '5000', min_fee_a: 44, min_fee_b: 155381, coins_per_utxo_size: '4310', max_block_size: 90112,
    })
    const out = await call(paramsRoute as never, {})
    expect(out.status).toBe(200)
    expect(out.headers['cache-control']).toBe('no-store')
    expect(out.body).toMatchObject({ maxTxSize: 16384, maxBlockBodySize: 90112 })
  })

  it('transaction: the chain\'s not-found 404 carries the marker header and is not cached', async () => {
    chain.txs.mockRejectedValue(notFound)
    const out = await call(txRoute as never, { transaction_id: HASH })
    expect([out.status, out.headers['x-chain-not-found'], out.headers['cache-control']]).toEqual([404, '1', 'no-store'])
  })
})
