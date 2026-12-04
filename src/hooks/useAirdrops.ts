import type { Airdrop } from '@/@types'
import { useAirdropStore } from '@/store'

/**
 * Only the legacy map containers read this, and nothing renders them (they are removed by #69),
 * so nothing loads airdrops into this store any more. The home page reads /api/airdrops itself.
 */
export const useAirdrops = (): { airdrops: Airdrop[] } => {
  const { airdrops } = useAirdropStore()

  return { airdrops }
}
