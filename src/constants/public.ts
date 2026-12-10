/** Public IPFS gateway used to render `ipfs://` references. Its origin is allowed in the CSP (next.config.ts). */
export const IPFS_GATEWAY_URL = process.env.NEXT_PUBLIC_IPFS_GATEWAY_URL || 'https://ipfs.filebase.io/ipfs/'
