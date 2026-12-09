import { Client, preprod, type Client as EvolutionClient } from '@evolution-sdk/evolution'
import { sleep } from '@/functions/sleep'

/** Evolution read client scoped to Cardano preprod; every wallet and TX builder is derived from it. */
export type ChainProvider = EvolutionClient.ReadClient

/** Demeter's Blockfrost-compatible preprod host. The key goes in the host. */
export const DEMETER_BLOCKFROST_PREPROD_HOST = 'cardano-preprod.blockfrost-m1.dmtr.host/api/v0'
export const KOIOS_PREPROD_BASE_URL = 'https://preprod.koios.rest/api/v1'

const RATE_LIMIT_RETRIES = 5

/** Back-off before retry number `attempt` (0-based): 2, 4, 8, 16, 16 s. */
export const rateLimitBackoffMs = (attempt: number): number => Math.min(2_000 * 2 ** attempt, 16_000)

/**
 * Wraps `fetch` so a 429 (or a dropped connection) from one of `hosts` is retried with back-off (Demeter's free tier allows
 * 5 req/s). Other hosts and other statuses pass through unchanged. After the last retry the 429
 * response is returned as is, so the caller sees the real error.
 */
export const fetchWithRateLimitRetry = (
  baseFetch: typeof fetch,
  hosts: Pick<Set<string>, 'has'>,
  wait: (ms: number) => Promise<unknown> = sleep
): typeof fetch => {
  const retried: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let host = ''
    try {
      host = new URL(url).host
    } catch {
      // relative URL: not ours
    }
    if (!hosts.has(host)) return baseFetch(input, init)

    for (let attempt = 0; ; attempt++) {
      let res: Response
      try {
        res = await baseFetch(input, init)
      } catch (error) {
        // A dropped connection ("fetch failed") is retried like a 429; aborts are not.
        if ((error as Error)?.name === 'AbortError' || attempt >= RATE_LIMIT_RETRIES) throw error
        await wait(rateLimitBackoffMs(attempt))
        continue
      }
      if (res.status !== 429 || attempt >= RATE_LIMIT_RETRIES) return res
      await res.arrayBuffer().catch(() => undefined) // free the connection
      await wait(rateLimitBackoffMs(attempt))
    }
  }
  return retried
}

const RETRY_HOSTS = Symbol.for('ada-drop.preprod.rateLimitRetryHosts')
type RetryingFetch = typeof fetch & { [RETRY_HOSTS]?: Set<string> }

/**
 * Evolution's providers call the global `fetch` and don't retry, so the retry is installed there
 * (once; later calls only add their host) and only ever touches the preprod provider hosts.
 */
const installRateLimitRetry = (host: string) => {
  const current = globalThis.fetch as RetryingFetch
  if (current[RETRY_HOSTS]) {
    current[RETRY_HOSTS].add(host)
    return
  }
  const hosts = new Set([host])
  const retrying: RetryingFetch = fetchWithRateLimitRetry(current.bind(globalThis), hosts)
  retrying[RETRY_HOSTS] = hosts
  globalThis.fetch = retrying
}

/**
 * Chain provider for the live preprod payout test. Always the preprod chain (network id 0).
 * - `BLOCKFROST_API_KEY_PREPROD` set: Demeter's Blockfrost-compatible preprod port.
 * - Otherwise: Koios public preprod (no key needed; `KOIOS_API_KEY` raises the rate limit).
 */
/** Current preprod tip slot from the same backend the provider uses (Koios `/tip`, Blockfrost `/blocks/latest`). */
export const createPreprodTipSlot = (env: Record<string, string | undefined> = process.env): (() => Promise<number>) => {
  const blockfrostKey = env.BLOCKFROST_API_KEY_PREPROD
  return async () => {
    if (blockfrostKey) {
      const res = await fetch(`https://${blockfrostKey}.${DEMETER_BLOCKFROST_PREPROD_HOST}/blocks/latest`)
      if (!res.ok) throw new Error(`Tip lookup failed (${res.status})`)
      return Number(((await res.json()) as { slot: number }).slot)
    }
    const headers: Record<string, string> = env.KOIOS_API_KEY ? { Authorization: `Bearer ${env.KOIOS_API_KEY}` } : {}
    const res = await fetch(`${KOIOS_PREPROD_BASE_URL}/tip`, { headers })
    if (!res.ok) throw new Error(`Tip lookup failed (${res.status})`)
    return Number(((await res.json()) as { abs_slot: number }[])[0].abs_slot)
  }
}

export const createPreprodProvider = (env: Record<string, string | undefined> = process.env): { provider: ChainProvider; name: string } => {
  const blockfrostKey = env.BLOCKFROST_API_KEY_PREPROD
  const make = Client.make(preprod)
  if (make.chain.id !== 0 || make.chain.networkMagic !== 1) throw new Error('Refusing a non-preprod chain')

  if (blockfrostKey) {
    const baseUrl = `https://${blockfrostKey}.${DEMETER_BLOCKFROST_PREPROD_HOST}`
    installRateLimitRetry(new URL(baseUrl).host)
    return { provider: make.withBlockfrost({ baseUrl }), name: 'demeter-blockfrost-preprod' }
  }

  installRateLimitRetry(new URL(KOIOS_PREPROD_BASE_URL).host)
  return {
    provider: make.withKoios({ baseUrl: KOIOS_PREPROD_BASE_URL, token: env.KOIOS_API_KEY || undefined }),
    name: 'koios-preprod',
  }
}
