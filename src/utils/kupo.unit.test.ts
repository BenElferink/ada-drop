import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sleep = vi.hoisted(() => vi.fn(() => Promise.resolve(true)))
vi.mock('@/functions/sleep', () => ({ sleep }))
vi.mock('@/constants/keys', () => ({ KUPO_API_URL: 'https://kupo.test', KUPO_API_KEY: 'key' }))

import { fetchUnspentMatches, KupoError, parseKupoJson } from './kupo'

const fetchMock = vi.fn()
const reply = (status: number, body = '[]', headers: Record<string, string> = {}) => Promise.resolve(new Response(body, { status, headers }))

describe('parseKupoJson', () => {
  it('turns integers past 2^53 into exact BigInts and leaves the rest as numbers', () => {
    const [match] = parseKupoJson<{ value: { coins: number; assets: Record<string, unknown> } }[]>(
      '[{"value":{"coins":1500000,"assets":{"p.a":1000000000000000001}}}]'
    )
    expect(match.value.coins).toBe(1500000)
    expect(match.value.assets['p.a']).toBe(1000000000000000001n)
  })
})

describe('fetchUnspentMatches', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
    sleep.mockClear()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('asks for unspent matches with the key header', async () => {
    fetchMock.mockImplementation(() => reply(200, '[{"address":"addr_a"}]'))

    await expect(fetchUnspentMatches('p.a')).resolves.toEqual([{ address: 'addr_a' }])
    expect(fetchMock).toHaveBeenCalledWith('https://kupo.test/matches/p.a?unspent', expect.objectContaining({ headers: expect.objectContaining({ 'dmtr-api-key': 'key' }) }))
  })

  it('waits out busy answers (Retry-After, else backoff) and retries', async () => {
    fetchMock
      .mockImplementationOnce(() => reply(503, '', { 'retry-after': '1' }))
      .mockImplementationOnce(() => reply(429))
      .mockImplementationOnce(() => reply(200, '[]'))

    await expect(fetchUnspentMatches('p.a')).resolves.toEqual([])
    expect(sleep.mock.calls).toEqual([[1000], [4000]])
  })

  it('reports busy after its retries as 429, so routes answer 503 + Retry-After', async () => {
    fetchMock.mockImplementation(() => reply(503))
    await expect(fetchUnspentMatches('p.a')).rejects.toMatchObject({ status_code: 429 })
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('passes other statuses through without retrying', async () => {
    fetchMock.mockImplementation(() => reply(400, 'bad pattern'))
    await expect(fetchUnspentMatches('p.a')).rejects.toMatchObject({ status_code: 400 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('maps a timeout to 504', async () => {
    fetchMock.mockImplementation(() => Promise.reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' })))
    await expect(fetchUnspentMatches('p.a')).rejects.toMatchObject({ status_code: 504 })
  })

  it('maps a timeout while the body is downloading to 504', async () => {
    const body = new ReadableStream({
      pull: (controller) => controller.error(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })),
    })
    fetchMock.mockImplementation(() => Promise.resolve(new Response(body, { status: 200 })))
    await expect(fetchUnspentMatches('p.a')).rejects.toMatchObject({ name: 'KupoError', status_code: 504 })
  })

  it('caps a long Retry-After at 10 s', async () => {
    fetchMock.mockImplementationOnce(() => reply(503, '', { 'retry-after': '120' })).mockImplementationOnce(() => reply(200, '[]'))
    await fetchUnspentMatches('p.a')
    expect(sleep).toHaveBeenCalledWith(10_000)
  })

  it('refuses responses past the size cap', async () => {
    fetchMock.mockImplementation(() => reply(200, JSON.stringify([{ address: 'x'.repeat(100) }])))
    const error = await fetchUnspentMatches('p.a', { maxBytes: 50 }).catch((e) => e)
    expect(error).toBeInstanceOf(KupoError)
    expect(error.status_code).toBe(413)
  })
})
