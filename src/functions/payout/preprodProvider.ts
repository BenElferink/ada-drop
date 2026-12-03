import { BlockfrostProvider, KoiosProvider, type IFetcher, type ISubmitter } from '@meshsdk/core'
import { sleep } from '@/functions/sleep'

export type ChainProvider = IFetcher & ISubmitter

/** Demeter's Blockfrost-compatible preprod host. Mesh sends no key header, so the key goes in the host. */
export const DEMETER_BLOCKFROST_PREPROD_HOST = 'cardano-preprod.blockfrost-m1.dmtr.host/api/v0'

const RATE_LIMIT_RETRIES = 5

/** Mesh providers throw a serialized HTTP error; a 429 shows up as `"status":429` in it. */
export const isRateLimited = (error: unknown): boolean => {
  const e = error as { status?: number; response?: { status?: number } } | null
  if (e?.status === 429 || e?.response?.status === 429) return true
  let text: string
  try {
    text = typeof error === 'string' ? error : JSON.stringify(error) ?? String(error)
  } catch {
    text = String(error)
  }
  return /"status":\s*429\b/.test(text) || (error instanceof Error && /"status":\s*429\b/.test(error.message))
}

/**
 * Retries any provider call that the API rate-limited (Demeter's free tier allows 5 req/s and
 * Mesh's providers don't retry), backing off 2, 4, 8, 16, 16 s. Other errors pass through unchanged.
 */
export const withRateLimitRetry = <T extends object>(provider: T, wait: (ms: number) => Promise<unknown> = sleep): T =>
  new Proxy(provider, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver)
      if (typeof value !== 'function') return value

      return async (...args: unknown[]) => {
        for (let attempt = 0; ; attempt++) {
          try {
            return await value.apply(target, args)
          } catch (error) {
            if (!isRateLimited(error) || attempt >= RATE_LIMIT_RETRIES) throw error
            await wait(Math.min(2_000 * 2 ** attempt, 16_000))
          }
        }
      }
    },
  })

/**
 * Chain provider for the live preprod payout test.
 * - `BLOCKFROST_API_KEY_PREPROD` set: Demeter's Blockfrost-compatible preprod port.
 * - Otherwise: Koios public preprod (no key needed; `KOIOS_API_KEY` raises the rate limit).
 */
export const createPreprodProvider = (env: NodeJS.ProcessEnv = process.env): { provider: ChainProvider; name: string } => {
  const blockfrostKey = env.BLOCKFROST_API_KEY_PREPROD

  if (blockfrostKey) {
    return {
      provider: withRateLimitRetry(new BlockfrostProvider(`https://${blockfrostKey}.${DEMETER_BLOCKFROST_PREPROD_HOST}`)),
      name: 'demeter-blockfrost-preprod',
    }
  }

  return {
    // KoiosProvider only sends an Authorization header when given a token
    provider: withRateLimitRetry(new KoiosProvider('preprod', env.KOIOS_API_KEY as string)),
    name: 'koios-preprod',
  }
}
