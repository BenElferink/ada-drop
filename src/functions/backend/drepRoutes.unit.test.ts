import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextApiRequest, NextApiResponse } from 'next'

const chain = vi.hoisted(() => ({ governance: { drepsById: vi.fn(), drepsByIdMetadata: vi.fn(), drepsByIdDelegators: vi.fn() } }))
vi.mock('@/utils/blockfrost', () => ({ default: chain }))

import infoRoute, { givenNameOf } from '@/pages/api/drep/[drep_id]/index'
import delegatorsRoute from '@/pages/api/drep/[drep_id]/delegators'

const CIP129 = 'drep1y24tjwhn6e436jcsz839r48qslrmtyz6ahxthhr99h7jglq56vmey'
const LEGACY = 'drep142un4u7kdvw5kyq3ufgafcy8c76eqkhdejaacefdl5j8ctnwxzy'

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

beforeEach(() => {
  Object.values(chain.governance).forEach((fn) => fn.mockReset())
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET /api/drep/:id', () => {
  it('answers the canonical ID, status and CIP-119 name for any accepted form', async () => {
    chain.governance.drepsById.mockResolvedValue({ drep_id: CIP129, active: true, retired: false, expired: false })
    chain.governance.drepsByIdMetadata.mockResolvedValue({ json_metadata: { body: { givenName: { '@value': ' Some DRep ' } } } })

    const out = await call(infoRoute as never, { drep_id: LEGACY })

    expect(out.status).toBe(200)
    expect(out.body).toEqual({ drepId: CIP129, name: 'Some DRep', active: true, retired: false, expired: false })
    expect(chain.governance.drepsById).toHaveBeenCalledWith(CIP129)
  })

  it('still answers when the metadata fails', async () => {
    chain.governance.drepsById.mockResolvedValue({ drep_id: CIP129, active: false, retired: true, expired: false })
    chain.governance.drepsByIdMetadata.mockRejectedValue({ status_code: 404 })

    const out = await call(infoRoute as never, { drep_id: CIP129 })
    expect(out.body).toEqual({ drepId: CIP129, name: '', active: false, retired: true, expired: false })
  })

  it('refuses forms it does not accept without calling the chain API', async () => {
    const out = await call(infoRoute as never, { drep_id: 'drep_always_abstain' })
    expect(out.status).toBe(400)
    expect(out.headers['content-type']).toBe('text/plain; charset=utf-8')
    expect(chain.governance.drepsById).not.toHaveBeenCalled()
  })

  it('answers 400 for a DRep the chain API does not know', async () => {
    chain.governance.drepsById.mockRejectedValue({ status_code: 404, message: 'Not found' })
    chain.governance.drepsByIdMetadata.mockRejectedValue({ status_code: 404 })
    expect((await call(infoRoute as never, { drep_id: CIP129 })).status).toBe(400)
  })

  it('reads givenName as a string or a JSON-LD value', () => {
    expect(givenNameOf({ body: { givenName: 'Plain' } })).toBe('Plain')
    expect(givenNameOf({ body: { givenName: { '@value': 'Ld' } } })).toBe('Ld')
    expect(givenNameOf(null)).toBe('')
    expect(givenNameOf({ body: { givenName: 5 } })).toBe('')
  })
})

describe('GET /api/drep/:id/delegators', () => {
  it('pages the canonical ID 100 at a time in ascending order and maps the rows', async () => {
    chain.governance.drepsByIdDelegators.mockResolvedValue([
      { address: 'stake1a', amount: '54989076185' },
      { address: 'stake1b', amount: '0' },
    ])

    const out = await call(delegatorsRoute as never, { drep_id: LEGACY, page: '3' })

    expect(chain.governance.drepsByIdDelegators).toHaveBeenCalledWith(CIP129, { count: 100, page: 3, order: 'asc' })
    expect(out.status).toBe(200)
    expect(out.body).toEqual({
      drepId: CIP129,
      page: 3,
      delegators: [
        { stakeKey: 'stake1a', delegatedLovelaces: 54989076185 },
        { stakeKey: 'stake1b', delegatedLovelaces: 0 },
      ],
    })
  })

  it.each(['0', '-1', '1.5', 'x'])('refuses page %s', async (page) => {
    expect((await call(delegatorsRoute as never, { drep_id: CIP129, page })).status).toBe(400)
    expect(chain.governance.drepsByIdDelegators).not.toHaveBeenCalled()
  })

  it.each([
    ['rate limited', 429],
    ['out of heavy-scan slots', 503],
  ])('answers 503 with Retry-After when the chain API is %s', async (_, status_code) => {
    chain.governance.drepsByIdDelegators.mockRejectedValue({ status_code })
    const out = await call(delegatorsRoute as never, { drep_id: CIP129, page: '1' })
    expect(out.status).toBe(503)
    expect(out.headers['retry-after']).toBe('30')
  })

  it('answers 500 on other chain failures, so the snapshot stops instead of paying a partial list', async () => {
    chain.governance.drepsByIdDelegators.mockRejectedValue({ status_code: 500 })
    expect((await call(delegatorsRoute as never, { drep_id: CIP129, page: '1' })).status).toBe(500)
  })
})
