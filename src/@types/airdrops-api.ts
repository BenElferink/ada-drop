// Response shapes of the /api/airdrops read routes (#52). Quantities are on-chain base units
// (lovelace, or the token's smallest unit) as decimal strings: format them with `token.decimals`.
// Timestamps are ISO 8601 strings (UTC, millisecond precision).

/** How the recipients were chosen. `AirdropListItem.method` is null for airdrops recorded before it was stored. */
export type AirdropMethodCode = 'holders' | 'delegators' | 'custom'

export interface AirdropTokenInfo {
  id: string // 'lovelace' or policy id + hex asset name
  name: string
  ticker: string
  decimals: number
  thumb: string // URL or ipfs:// reference; may be ''
}

/**
 * GET /api/airdrops → items[]
 * `legacy`: a summary copied from Firestore, which recorded no transactions or recipients for it
 * (2022-12 → 2025-02). `totalQty` is the recorded total; `recipientCount` and `txCount` are 0 because
 * they were not recorded, so show them as unknown; it has no txs or recipients to list.
 */
export interface AirdropListItem {
  id: string
  createdAt: string
  creatorStakeKey: string
  token: AirdropTokenInfo
  method: AirdropMethodCode | null
  totalQty: string
  recipientCount: number
  txCount: number
  legacy: boolean
}

/** A paged list. `nextCursor` is null on the last page; pass it back as `cursor=` for the next one. */
export interface Paged<T> {
  items: T[]
  nextCursor: string | null
}

/** GET /api/airdrops?cursor=&limit=&month=YYYY-MM&q= */
export type AirdropListResponse = Paged<AirdropListItem>

/** GET /api/airdrops/:id → txs[] (oldest first) */
export interface AirdropTxSummary {
  txHash: string
  createdAt: string
  recipientCount: number
  totalQty: string
}

/** GET /api/airdrops/:id */
export interface AirdropDetailResponse extends AirdropListItem {
  txs: AirdropTxSummary[]
}

/** GET /api/airdrops/:id/recipients → items[] (biggest qty first, ties by txHash, then stakeKey) */
export interface AirdropRecipientItem {
  stakeKey: string
  txHash: string
  qty: string
}

/** GET /api/airdrops/:id/recipients?tx=&cursor=&limit= */
export type AirdropRecipientsResponse = Paged<AirdropRecipientItem>

/** GET /api/airdrops/months → newest first; months are UTC */
export interface AirdropMonthCount {
  month: string // 'YYYY-MM'
  count: number
}

export type AirdropMonthsResponse = AirdropMonthCount[]

/** Body of every 4xx/5xx answer from these routes. */
export interface ApiErrorResponse {
  error: string
}
