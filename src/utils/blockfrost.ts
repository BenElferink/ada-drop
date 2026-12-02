import { BLOCKFROST_API_KEY, BLOCKFROST_API_URL, BLOCKFROST_RATE_LIMIT_RPS } from '@/constants'
import { BlockFrostAPI } from '@blockfrost/blockfrost-js'

const RETRY_STATUS_CODES = [408, 413, 429, 500, 502, 503, 504, 520, 521, 522, 524]
const RETRY_ERROR_CODES = ['ETIMEDOUT', 'ECONNRESET', 'EADDRINUSE', 'ECONNREFUSED', 'EPIPE', 'ENOTFOUND', 'ENETUNREACH', 'EAI_AGAIN', 'EPROTO']

/**
 * Blockfrost-compatible client (Demeter by default, see docs/chain-provider.md).
 * Demeter answers `429` with an empty body and no `Retry-After`, counted in one-minute windows,
 * so requests are paced client-side and `429`s back off for up to a minute.
 */
const blockfrost = new BlockFrostAPI({
  projectId: BLOCKFROST_API_KEY,
  customBackend: BLOCKFROST_API_URL,
  rateLimiter: {
    size: BLOCKFROST_RATE_LIMIT_RPS,
    increaseInterval: 1000,
    increaseAmount: BLOCKFROST_RATE_LIMIT_RPS,
  },
  retrySettings: {
    limit: 6,
    methods: ['GET', 'PUT', 'HEAD', 'DELETE', 'OPTIONS', 'TRACE'],
    statusCodes: RETRY_STATUS_CODES,
    errorCodes: RETRY_ERROR_CODES,
    calculateDelay: ({ computedValue, attemptCount, error }) => {
      if (computedValue === 0) return 0
      if (error?.response?.statusCode === 429) return Math.min(2_000 * 2 ** (attemptCount - 1), 60_000)
      return 1_000
    },
    maxRetryAfter: undefined,
  },
})

export default blockfrost
