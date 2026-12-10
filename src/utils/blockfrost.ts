import { BLOCKFROST_API_KEY, BLOCKFROST_API_URL, BLOCKFROST_RATE_LIMIT_RPS } from '@/constants/keys'
import { BlockFrostAPI } from '@blockfrost/blockfrost-js'

const RETRY_STATUS_CODES = [408, 413, 429, 500, 502, 503, 504, 520, 521, 522, 524]
const RETRY_ERROR_CODES = ['ETIMEDOUT', 'ECONNRESET', 'EADDRINUSE', 'ECONNREFUSED', 'EPIPE', 'ENOTFOUND', 'ENETUNREACH', 'EAI_AGAIN', 'EPROTO']

/**
 * Blockfrost-compatible client (Demeter by default, see docs/chain-provider.md).
 * - Demeter answers `429` with an empty body and no `Retry-After`, counted in one-minute windows,
 *   so requests are paced client-side and `429`s back off for about 46 s in total.
 * - Heavy queries (holders of a widely held token) can take close to Demeter's 120 s deadline, so a
 *   request may run 115 s and is retried once; the retry often hits Demeter's response cache.
 * Worst case for one call: 115 s timeout + 1 s + 429 backoffs (4+8+16+16 s) + 115 s timeout ≈ 275 s,
 * inside the API routes' 300 s maxDuration.
 */
const blockfrost = new BlockFrostAPI({
  projectId: BLOCKFROST_API_KEY,
  customBackend: BLOCKFROST_API_URL,
  requestTimeout: 115_000,
  rateLimiter: {
    size: BLOCKFROST_RATE_LIMIT_RPS,
    increaseInterval: 1000,
    increaseAmount: BLOCKFROST_RATE_LIMIT_RPS,
  },
  retrySettings: {
    limit: 5,
    methods: ['GET', 'PUT', 'HEAD', 'DELETE', 'OPTIONS', 'TRACE'],
    statusCodes: RETRY_STATUS_CODES,
    errorCodes: RETRY_ERROR_CODES,
    calculateDelay: ({ computedValue, attemptCount, error }) => {
      if (computedValue === 0) return 0
      // Rate limited: 2, 4, 8, 16, 16 s (Demeter counts per minute; this spans ~46 s)
      if (error?.response?.statusCode === 429) return Math.min(2_000 * 2 ** (attemptCount - 1), 16_000)
      // Timeouts and 5xx: one retry
      return attemptCount <= 1 ? 1_000 : 0
    },
    maxRetryAfter: undefined,
  },
})

export default blockfrost
