import { completeAirdropRoute } from '@/db/handlers/airdropWrites'

// POST /api/airdrops/:id/complete: mark an airdrop with verified txs as completed
export const config = {
  api: { bodyParser: { sizeLimit: '1kb' } },
}

export default completeAirdropRoute
