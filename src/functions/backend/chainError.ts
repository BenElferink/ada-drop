/** Message blockfrost.io sends with 404s. The client's tx confirmation polling matches it verbatim. */
export const CHAIN_NOT_FOUND_MESSAGE = 'The requested component has not been found.'

const statusOf = (error: unknown): number | undefined => (error as { status_code?: number } | null)?.status_code

/**
 * Decide by HTTP status, not by message text: Blockfrost-compatible APIs word errors differently,
 * and Demeter answers some 404s (e.g. unknown txs) with an empty body.
 */
export const isChainNotFound = (error: unknown): boolean => statusOf(error) === 404

/** Not found (404) or rejected as malformed (400). */
export const isChainNotFoundOrInvalid = (error: unknown): boolean => [400, 404].includes(statusOf(error) as number)
