import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sleep = vi.hoisted(() => vi.fn(() => Promise.resolve(true)))
vi.mock('@/functions/sleep', () => ({ sleep }))
vi.mock('@/constants/keys', () => ({ KUPO_API_URL: 'https://kupo.test', KUPO_API_KEY: 'key' }))

import { createJsonArraySplitter, fetchUnspentMatches, KupoError, parseKupoJson, streamUnspentMatches } from './kupo'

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

describe('createJsonArraySplitter', () => {
  const split = (chunks: string[]) => {
    const out: string[] = []
    const splitter = createJsonArraySplitter((text) => out.push(text))
    chunks.forEach(splitter.push)
    splitter.end()
    return out.map((text) => JSON.parse(text))
  }

  it('emits each top-level object, whatever the chunk boundaries', () => {
    const body = JSON.stringify([{ a: 1, v: { b: { c: 2 } } }, { a: 2 }, { a: 3, s: 'x' }])
    const expected = JSON.parse(body)
    for (let size = 1; size <= body.length; size++) {
      const chunks = body.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) as string[]
      expect(split(chunks)).toEqual(expected)
    }
  })

  it('ignores braces and escaped quotes inside strings', () => {
    const objects = [{ s: 'a{b}c' }, { s: 'q\\"}{' }, { s: '\\\\' }]
    expect(split([JSON.stringify(objects)])).toEqual(objects)
  })

  it('emits nothing for an empty array', () => {
    expect(split(['[', ' ]'])).toEqual([])
  })

  it.each([
    ['cut inside an object', ['[{"a":1},{"a":"x', 'y']],
    ['cut between objects', ['[{"a":1},']],
    ['cut inside a string', ['[{"a":"}']],
    ['empty', ['']],
    ['not a list', ['{"hint":"invalid pattern"}']],
    ['text after the list', ['[{"a":1}] x']],
    ['two lists', ['[][]']],
  ])('throws when the body is %s', (_label, chunks) => {
    expect(() => split(chunks)).toThrow()
  })
})

describe('streamUnspentMatches', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
  })
  afterEach(() => vi.unstubAllGlobals())

  const streamOf = (parts: string[]) =>
    new ReadableStream({
      start(controller) {
        parts.forEach((part) => controller.enqueue(new TextEncoder().encode(part)))
        controller.close()
      },
    })

  it('hands over each match as it streams in, with exact big amounts', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response(streamOf(['[{"address":"a","value":{"coins":1,"assets":{"p.x":10000000000', '00000001}}},', '{"address":"b"}]']), { status: 200 }))
    )
    const seen: any[] = []

    await expect(streamUnspentMatches('p.*', (m) => seen.push(m))).resolves.toBe(2)
    expect(seen[0].value.assets['p.x']).toBe(1000000000000000001n)
    expect(seen[1]).toEqual({ address: 'b' })
    expect(fetchMock).toHaveBeenCalledWith('https://kupo.test/matches/p.*?unspent', expect.anything())
  })

  it('refuses a stream past the byte cap', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response(streamOf(['[{"address":"', 'x'.repeat(100), '"}]']), { status: 200 })))
    await expect(streamUnspentMatches('p.*', () => {}, { maxBytes: 50 })).rejects.toMatchObject({ status_code: 413 })
  })

  it.each([
    ['cut short', ['[{"address":"a"},{"address":"b","val']],
    ['empty', []],
  ])('fails a body that is %s (502), never returns a shorter list', async (_label, parts) => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response(streamOf(parts), { status: 200 })))
    await expect(streamUnspentMatches('p.*', () => {})).rejects.toMatchObject({ name: 'KupoError', status_code: 502 })
  })

  it('maps a timeout mid-stream to 504', async () => {
    const body = new ReadableStream({
      pull: (controller) => controller.error(Object.assign(new Error('timed out'), { name: 'TimeoutError' })),
    })
    fetchMock.mockImplementation(() => Promise.resolve(new Response(body, { status: 200 })))
    await expect(streamUnspentMatches('p.*', () => {})).rejects.toMatchObject({ name: 'KupoError', status_code: 504 })
  })
})
