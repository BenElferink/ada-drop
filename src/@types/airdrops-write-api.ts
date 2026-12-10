import type { AirdropMethodCode } from './airdrops-api'

// Request and response shapes of the /api/airdrops write routes (#54). Quantities are on-chain base
// units as decimal strings. Errors are `ApiErrorResponse` (`{ error }`).

/**
 * `code` on a write route's error body, for errors a retry can't fix.
 * `db_unavailable`: 503 because the server has no database configured, or its database lacks a
 * migration the write routes need.
 */
export type AirdropWriteErrorCode = 'db_unavailable'

export interface AirdropWriteErrorResponse {
  error: string
  code?: AirdropWriteErrorCode
}

/**
 * POST /api/airdrops with `Authorization: Bearer <write token>` → 200: the token is valid for this
 * stake key's airdrops until `expiresAt` (ISO time). Stores nothing.
 */
export interface AirdropWriteTokenResponse {
  creatorStakeKey: string
  expiresAt: string
}

/** POST /api/airdrops/:id/txs, with the creator's write token */
export interface AirdropTxRecordRequest {
  tokenId: string
  method: AirdropMethodCode | null
  txHash: string
  recipients: { stakeKey: string; qty: string }[]
}

/** POST /api/airdrops/:id/txs → 201 / 200 (recorded) or 202 (not on-chain yet, retry after `retryAfter` s) */
export type AirdropTxRecordResponse =
  | { status: 'recorded'; txHash: string; duplicate: boolean; recipientCount?: number; totalQty?: string }
  | { status: 'pending'; txHash: string; retryAfter: number }

/** POST /api/airdrops/:id/complete → 200 */
export interface AirdropCompleteResponse {
  id: string
  status: 'completed'
}
