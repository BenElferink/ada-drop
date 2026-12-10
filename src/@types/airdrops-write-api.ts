// Request and response shapes of the /api/airdrops write routes (#54). Quantities are on-chain base
// units as decimal strings. Errors are `ApiErrorResponse` (`{ error }`).

import type { AirdropMethodCode } from './airdrops-api'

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
 * @deprecated The old unauthenticated create body. Since #135 `POST /api/airdrops` takes a write
 * token instead (see AirdropWriteTokenResponse); this stays only until the payout flow sends one.
 */
export interface AirdropCreateRequest {
  creatorStakeKey: string
  tokenId: string // 'lovelace' or policy id + hex asset name
  method: AirdropMethodCode | null
}

/** @deprecated See AirdropCreateRequest. */
export interface AirdropCreatedResponse {
  id: string
}

/**
 * POST /api/airdrops with `Authorization: Bearer <write token>` → 200: the token is valid for this
 * airdrop until `expiresAt` (ISO time). Nothing is stored until the airdrop's first tx is verified.
 */
export interface AirdropWriteTokenResponse {
  id: string
  expiresAt: string
}

/** POST /api/airdrops/:id/txs */
export interface AirdropTxRecordRequest {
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
