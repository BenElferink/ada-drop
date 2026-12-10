// #182: the wallet route answers 400 for an id that isn't a wallet, told by the error's type, never its message.
import { describe, expect, it, vi } from 'vitest'
import type { NextApiRequest, NextApiResponse } from 'next'

const blockfrost = vi.hoisted(() => ({ addresses: vi.fn() }))
vi.mock('@/utils/blockfrost', () => ({ default: blockfrost }))

import walletRoute from '@/pages/api/wallet/[wallet_id]/index'
import resolveWalletIdentifiers, { InvalidWalletIdentifierError } from './resolveWalletIdentifiers'
import { ERROR_TYPES } from '@/constants'

const ADDR = 'addr1q9ld26v2lv8wvrxxmvg90pn8n8n5k6tdst06q2s856rwmvnueldzuuqmnsye359fqrk8hwvenjnqultn7djtrlft7jnq7dy7wv'

const call = async (walletId: string) => {
  const out = { status: 0, body: undefined as unknown }
  const res = {
    setHeader: () => res,
    status: (s: number) => ((out.status = s), res),
    json: (b: unknown) => ((out.body = b), res),
    end: (b?: unknown) => ((out.body = b), res),
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await walletRoute({ method: 'GET', query: { wallet_id: walletId } } as unknown as NextApiRequest, res as unknown as NextApiResponse)
  return out
}

describe('wallet route', () => {
  it('an id that is not a wallet is an InvalidWalletIdentifierError, answered 400', async () => {
    await expect(resolveWalletIdentifiers('not a wallet')).rejects.toBeInstanceOf(InvalidWalletIdentifierError)
    expect((await call('not a wallet')).status).toBe(400)
  })

  it('any other error is not a 400, even with the same message', async () => {
    blockfrost.addresses.mockRejectedValue(new Error(ERROR_TYPES['INVALID_WALLET_IDENTIFIER']))
    expect((await call(ADDR)).status).toBe(500)
  })
})
