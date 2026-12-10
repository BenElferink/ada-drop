import { recordAirdropTxRoute } from '@/db/handlers/airdropWrites'

// POST /api/airdrops/:id/txs: record a payout tx after verifying it on-chain (see the handler)
export const config = {
  maxDuration: 300,
  // A payout tx claims at most MAX_TX_RECIPIENTS recipients, so its body stays small.
  api: { bodyParser: { sizeLimit: '64kb' } },
}

export default recordAirdropTxRoute
