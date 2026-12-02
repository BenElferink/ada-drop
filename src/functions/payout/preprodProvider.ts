import { BlockfrostProvider, KoiosProvider, type IFetcher, type ISubmitter } from '@meshsdk/core'

export type ChainProvider = IFetcher & ISubmitter

/** Demeter's Blockfrost-compatible preprod host. Mesh sends no key header, so the key goes in the host. */
export const DEMETER_BLOCKFROST_PREPROD_HOST = 'cardano-preprod.blockfrost-m1.dmtr.host/api/v0'

/**
 * Chain provider for the live preprod payout test.
 * - `BLOCKFROST_API_KEY_PREPROD` set: Demeter's Blockfrost-compatible preprod port.
 * - Otherwise: Koios public preprod (no key needed; `KOIOS_API_KEY` raises the rate limit).
 */
export const createPreprodProvider = (env: NodeJS.ProcessEnv = process.env): { provider: ChainProvider; name: string } => {
  const blockfrostKey = env.BLOCKFROST_API_KEY_PREPROD

  if (blockfrostKey) {
    return {
      provider: new BlockfrostProvider(`https://${blockfrostKey}.${DEMETER_BLOCKFROST_PREPROD_HOST}`),
      name: 'demeter-blockfrost-preprod',
    }
  }

  return {
    // KoiosProvider only sends an Authorization header when given a token
    provider: new KoiosProvider('preprod', env.KOIOS_API_KEY as string),
    name: 'koios-preprod',
  }
}
