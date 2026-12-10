import { beforeEach, describe, expect, it, vi } from 'vitest'

const axios = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('axios', () => ({ default: axios }))

import cardanoTokenRegistry from './cardano-token-registry'

const POLICY = 'ab'.repeat(28)

describe('token registry requests', () => {
  beforeEach(() => {
    axios.get.mockReset()
    axios.get.mockResolvedValue({ data: { subject: POLICY } })
  })

  it.each([POLICY, `${POLICY}4144412044524f50`, `${POLICY}${'ff'.repeat(32)}`])('asks the registry for token %s', async (id) => {
    await expect(cardanoTokenRegistry.getTokenInformation(id)).resolves.toEqual({ subject: POLICY })
    expect(axios.get).toHaveBeenCalledWith(`https://tokens.cardano.org/metadata/${id}`, expect.anything())
  })

  it.each(['', 'lovelace', POLICY.slice(2), `${POLICY}a`, `${POLICY}${'ff'.repeat(33)}`, `${POLICY}/../../x`, `${POLICY}?x=1`, `${POLICY}@evil.example`])(
    'rejects %j without a request',
    async (id) => {
      await expect(cardanoTokenRegistry.getTokenInformation(id)).rejects.toThrow(TypeError)
      expect(axios.get).not.toHaveBeenCalled()
    }
  )
})
