/** Demeter (TxPipe) Blockfrost-compatible API, mainnet. See docs/chain-provider.md */
export const DEMETER_BLOCKFROST_MAINNET_URL = 'https://cardano-mainnet.blockfrost-m1.dmtr.host/api/v0'

/** Base URL of any Blockfrost-compatible API (including the version path, e.g. `/api/v0`). */
export const BLOCKFROST_API_URL = process.env.BLOCKFROST_API_URL || DEMETER_BLOCKFROST_MAINNET_URL
/** API key for the port behind BLOCKFROST_API_URL (sent as the `project_id` header). */
export const BLOCKFROST_API_KEY = process.env.BLOCKFROST_API_KEY || ''
/** Requests per second the port allows (Demeter free tier: 5). A whole number ≥ 1; also the page batch size. */
export const BLOCKFROST_RATE_LIMIT_RPS = Math.max(1, Math.floor(Number(process.env.BLOCKFROST_RATE_LIMIT_RPS) || 5))

/** Demeter (TxPipe) Kupo port, mainnet. Token holder lists come from Kupo when KUPO_API_KEY is set. */
export const DEMETER_KUPO_MAINNET_URL = 'https://cardano-mainnet-v2.kupo-m1.dmtr.host'
/** Base URL of a Kupo-compatible API (no trailing slash). */
export const KUPO_API_URL = (process.env.KUPO_API_URL || DEMETER_KUPO_MAINNET_URL).replace(/\/+$/, '')
/** Key of the port behind KUPO_API_URL (sent as `dmtr-api-key`). Empty: holder lists use the Blockfrost API. */
export const KUPO_API_KEY = process.env.KUPO_API_KEY || ''

/** Public IPFS gateway used to render `ipfs://` references. */
export const IPFS_GATEWAY_URL = process.env.NEXT_PUBLIC_IPFS_GATEWAY_URL || 'https://ipfs.filebase.io/ipfs/'

export const FIREBASE_API_KEY = process.env.NEXT_PUBLIC_FIREBASE_API_KEY
export const FIREBASE_APP_ID = process.env.NEXT_PUBLIC_FIREBASE_APP_ID
export const FIREBASE_AUTH_DOMAIN = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN
export const FIREBASE_MESSAGING_SENDER_ID = process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID
export const FIREBASE_PROJECT_ID = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID
export const FIREBASE_STORAGE_BUCKET = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET
