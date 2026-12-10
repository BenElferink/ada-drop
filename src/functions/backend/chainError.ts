/** Message blockfrost.io sends with 404s. The client's tx confirmation polling matches it verbatim. */
export const CHAIN_NOT_FOUND_MESSAGE = 'The requested component has not been found.'

/**
 * Set (to `1`) on our routes' 404s that mean "the chain API doesn't know this TX/UTxO". A 404
 * without it (a misrouted request, a missing route) proves nothing about the chain.
 */
export const CHAIN_NOT_FOUND_HEADER = 'X-Chain-Not-Found'

const statusOf = (error: unknown): number | undefined => (error as { status_code?: number } | null)?.status_code

/**
 * Decide by HTTP status, not by message text: Blockfrost-compatible APIs word errors differently,
 * and Demeter answers some 404s (e.g. unknown txs) with an empty body.
 */
export const isChainNotFound = (error: unknown): boolean => statusOf(error) === 404

/** The chain API still answered 429 after the client's own paced retries. */
export const isChainRateLimited = (error: unknown): boolean => statusOf(error) === 429

/** Seconds the browser should wait after a 503 caused by the chain API's rate limit. */
export const CHAIN_BUSY_RETRY_AFTER_SECONDS = 30
export const CHAIN_BUSY_MESSAGE = 'Chain API rate limit reached, retry shortly'

/** Not found (404) or rejected as malformed (400). */
export const isChainNotFoundOrInvalid = (error: unknown): boolean => [400, 404].includes(statusOf(error) as number)
