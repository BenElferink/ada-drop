// Request and response shapes of the /api/airdrops write routes (#54). Quantities are on-chain base
// units as decimal strings. Errors are `ApiErrorResponse` (`{ error }`).

import type { AirdropMethodCode } from './airdrops-api'

/** POST /api/airdrops */
export interface AirdropCreateRequest {
  creatorStakeKey: string
  tokenId: string // 'lovelace' or policy id + hex asset name
  method: AirdropMethodCode | null
}

/** POST /api/airdrops → 201 */
export interface AirdropCreatedResponse {
  id: string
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
