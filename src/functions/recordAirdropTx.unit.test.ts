import { describe, expect, it, vi } from 'vitest'
import { AirdropRecordError, checkAirdropWriteToken, completeAirdropRecord, createAirdropRecord, recordAirdropTx } from './recordAirdropTx'

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers })

const scripted = (...answers: (Response | Error)[]) => {
  const calls: { url: string; body: unknown }[] = []
  const auth: (string | undefined)[] = []
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) })
    auth.push((init?.headers as Record<string, string> | undefined)?.Authorization)
    const next = answers.shift()
    if (!next) throw new Error('no more answers')
    if (next instanceof Error) throw next
    return next
  })
  const waits: number[] = []
  const sleep = async (ms: number) => void waits.push(ms)
  return { options: { fetch: fetchMock as unknown as typeof fetch, sleep }, calls, waits, auth }
}

describe('recordAirdropTx', () => {
  it('posts the claim with quantities as strings', async () => {
    const s = scripted(json(201, { status: 'recorded' }))
    await recordAirdropTx('abc', 'f'.repeat(64), [{ stakeKey: 'stake1x', quantity: 1_500_000 }], s.options)
    expect(s.calls).toEqual([{ url: '/api/airdrops/abc/txs', body: { txHash: 'f'.repeat(64), recipients: [{ stakeKey: 'stake1x', qty: '1500000' }] } }])
  })

  it('waits as told while the tx is not on-chain yet, then resolves', async () => {
    const s = scripted(
      json(202, { status: 'pending', retryAfter: 10 }, { 'Retry-After': '10' }),
      json(503, { error: 'busy' }, { 'Retry-After': '30' }),
      new TypeError('network down'),
      json(429, { error: 'slow down' }, { 'Retry-After': '7' }),
      json(200, { status: 'recorded', duplicate: true }),
    )
    await recordAirdropTx('abc', 'f'.repeat(64), [{ stakeKey: 'stake1x', quantity: '5' }], s.options)
    expect(s.waits).toEqual([10_000, 30_000, 5_000, 7_000])
  })

  it('fails at once when the server refuses the claim', async () => {
    const s = scripted(json(422, { error: 'No output pays 5 of the airdrop token to stake1x' }))
    const p = recordAirdropTx('abc', 'f'.repeat(64), [{ stakeKey: 'stake1x', quantity: 5 }], s.options)
    await expect(p).rejects.toBeInstanceOf(AirdropRecordError)
    await expect(p).rejects.toMatchObject({ status: 422, message: 'No output pays 5 of the airdrop token to stake1x' })
    expect(s.waits).toEqual([])
  })

  it('fails at once when the server has no database', async () => {
    const s = scripted(json(503, { error: 'Database not configured', code: 'db_unavailable' }))
    const p = recordAirdropTx('abc', 'f'.repeat(64), [{ stakeKey: 'stake1x', quantity: 5 }], s.options)
    await expect(p).rejects.toMatchObject({ status: 503, message: 'Database not configured' })
    expect(s.calls).toHaveLength(1)
    expect(s.waits).toEqual([])
  })

  it('gives up after the timeout', async () => {
    const s = scripted(...Array.from({ length: 5 }, () => json(202, { status: 'pending', retryAfter: 10 })))
    const p = recordAirdropTx('abc', 'f'.repeat(64), [{ stakeKey: 'stake1x', quantity: 5 }], { ...s.options, timeoutMs: 25_000 })
    await expect(p).rejects.toThrow('Could not record airdrop: transaction not on-chain yet')
  })
})

describe('createAirdropRecord / completeAirdropRecord', () => {
  it('creates and completes', async () => {
    const s = scripted(json(201, { id: 'new-id' }), json(200, { id: 'new-id', status: 'completed' }))
    expect(await createAirdropRecord({ creatorStakeKey: 'stake1c', tokenId: 'lovelace', method: 'custom' }, s.options)).toBe('new-id')
    await completeAirdropRecord('new-id', s.options)
    expect(s.calls.map((c) => c.url)).toEqual(['/api/airdrops', '/api/airdrops/new-id/complete'])
  })
})

describe('write token (#135)', () => {
  it('checks the token, then sends it on every write', async () => {
    const s = scripted(
      json(200, { id: 'abc', expiresAt: '2026-12-10T18:00:00.000Z' }),
      json(201, { status: 'recorded' }),
      json(200, { id: 'abc', status: 'completed' }),
    )
    expect(await checkAirdropWriteToken('tok', s.options)).toEqual({ id: 'abc', expiresAt: '2026-12-10T18:00:00.000Z' })
    await recordAirdropTx('abc', 'f'.repeat(64), [{ stakeKey: 'stake1x', quantity: 5 }], { ...s.options, writeToken: 'tok' })
    await completeAirdropRecord('abc', { ...s.options, writeToken: 'tok' })
    expect(s.calls.map((c) => c.url)).toEqual(['/api/airdrops', '/api/airdrops/abc/txs', '/api/airdrops/abc/complete'])
    expect(s.auth).toEqual(['Bearer tok', 'Bearer tok', 'Bearer tok'])
  })

  it('fails at once when the token is refused', async () => {
    const s = scripted(json(401, { error: 'The write token has expired' }))
    await expect(recordAirdropTx('abc', 'f'.repeat(64), [{ stakeKey: 'stake1x', quantity: 5 }], { ...s.options, writeToken: 'old' })).rejects.toMatchObject({
      status: 401,
      message: 'The write token has expired',
    })
    expect(s.waits).toEqual([])
  })
})
