// #198: the outside APIs are asked for JSON with `Accept`, not with `Accept-Encoding` (a header
// browsers refuse to set, and one that names compressions, not content types).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const axios = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('axios', () => ({ default: axios }))

import adaHandle from './ada-handle'
import cardanoTokenRegistry from './cardano-token-registry'
import cnftTools from './cnft-tools'

describe('outside API requests ask for JSON with Accept', () => {
  beforeEach(() => {
    axios.get.mockReset()
    axios.get.mockResolvedValue({ data: {} })
  })

  it.each([
    ['ADA Handle: handle', () => adaHandle.resolveHolderFromHandle('$ada')],
    ['ADA Handle: holder', () => adaHandle.resolveHandleFromHolder('stake1u9ew2ha4cs9v9eaqq6g2j2w0hyhut0qshafcum0cm4p4qdgh5ce76')],
    ['token registry', () => cardanoTokenRegistry.getTokenInformation('ab'.repeat(28))],
    ['cnft.tools ranks', () => cnftTools.getPolicyRanks('ab'.repeat(28))],
    ['cnft.tools tokens', () => cnftTools.getTokens('ab'.repeat(28))],
  ])('%s', async (_name, call) => {
    await call().catch(() => undefined)

    expect(axios.get).toHaveBeenCalled()
    for (const [, options] of axios.get.mock.calls) {
      expect(options.headers).toEqual({ Accept: 'application/json' })
    }
  })
})
