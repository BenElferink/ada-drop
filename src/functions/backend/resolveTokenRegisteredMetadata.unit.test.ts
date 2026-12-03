import { beforeEach, describe, expect, it, vi } from 'vitest'

const registry = vi.hoisted(() => ({ getTokenInformation: vi.fn() }))
const chain = vi.hoisted(() => ({ assetsById: vi.fn() }))

vi.mock('@/utils/cardano-token-registry', () => ({ default: registry }))
vi.mock('@/utils/blockfrost', () => ({ default: chain }))
vi.mock('@/functions/sleep', () => ({ sleep: () => Promise.resolve(true) }))

import resolveTokenRegisteredMetadata from './resolveTokenRegisteredMetadata'

const MIN = '29d222ce763455e3d7a09a665ce554f00ac89d2e99a1a83d267170c64d494e'
const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status } })

describe('resolveTokenRegisteredMetadata', () => {
  beforeEach(() => {
    registry.getTokenInformation.mockReset()
    chain.assetsById.mockReset()
  })

  it('uses complete metadata from the chain API without asking the registry', async () => {
    const result = await resolveTokenRegisteredMetadata(MIN, { ticker: 'MIN', decimals: 6, name: 'Minswap', description: '', url: null, logo: null })

    expect(result).toEqual({ ticker: 'MIN', decimals: 6, name: 'Minswap', logo: '' })
    expect(registry.getTokenInformation).not.toHaveBeenCalled()
  })

  it('reads the registry when the chain API served null metadata', async () => {
    registry.getTokenInformation.mockResolvedValue({ ticker: { value: 'MIN' }, decimals: { value: 6 }, name: { value: 'Minswap' }, logo: { value: 'b64' } })

    expect(await resolveTokenRegisteredMetadata(MIN, null)).toEqual({ ticker: 'MIN', decimals: 6, name: 'Minswap', logo: 'b64' })
  })

  it('retries a transient registry failure instead of falling back to 0 decimals', async () => {
    registry.getTokenInformation.mockRejectedValueOnce(httpError(503)).mockResolvedValue({ ticker: { value: 'MIN' }, decimals: { value: 6 } })

    expect((await resolveTokenRegisteredMetadata(MIN)).decimals).toBe(6)
    expect(registry.getTokenInformation).toHaveBeenCalledTimes(2)
    expect(chain.assetsById).not.toHaveBeenCalled()
  })

  it('throws when the registry keeps failing, so the route answers 500 instead of decimals 0', async () => {
    registry.getTokenInformation.mockRejectedValue(httpError(429))

    await expect(resolveTokenRegisteredMetadata(MIN)).rejects.toThrow('HTTP 429')
    expect(registry.getTokenInformation).toHaveBeenCalledTimes(3)
    expect(chain.assetsById).not.toHaveBeenCalled()
  })

  it('falls back to the chain API only when the registry has no entry (404)', async () => {
    registry.getTokenInformation.mockRejectedValue(httpError(404))
    chain.assetsById.mockResolvedValue({ metadata: null })

    expect(await resolveTokenRegisteredMetadata(MIN)).toEqual({ ticker: '', decimals: 0, name: '', logo: '' })
    expect(registry.getTokenInformation).toHaveBeenCalledTimes(1)
  })
})
