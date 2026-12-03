import { KUPO_API_KEY, KUPO_API_URL } from '@/constants/keys'
import { sleep } from '@/functions/sleep'

/** One unspent output, as Kupo's `/matches` returns it (only the fields we use). */
export interface KupoMatch {
  transaction_id: string
  output_index: number
  address: string
  value: {
    coins: number | bigint
    /** `{policy_id}.{asset_name}` (or `{policy_id}` for an empty asset name) → quantity */
    assets?: Record<string, number | bigint>
  }
  created_at: { slot_no: number; header_hash: string }
}

/** Thrown for a failed Kupo request; `status_code` follows the chain-error helpers (429 = busy, retry later). */
export class KupoError extends Error {
  constructor(message: string, readonly status_code: number) {
    super(message)
    this.name = 'KupoError'
  }
}

/** Just under Demeter's 120 s deadline; one heavy scan per route call keeps us inside maxDuration 300 s. */
const KUPO_TIMEOUT_MS = 115_000
/** Busy answers (429, or 503 when every heavy-scan slot is taken) are retried this many times. */
const KUPO_BUSY_RETRIES = 3
/** Refuse bodies past this size: parsing needs several times the text's size in memory. */
export const KUPO_MAX_RESPONSE_BYTES = 96 * 1024 * 1024
/** Longest Retry-After we honour, so retries plus a scan stay inside the route's 300 s. */
const KUPO_MAX_RETRY_AFTER_MS = 10_000

export const isKupoEnabled = (): boolean => !!KUPO_API_KEY

/**
 * Kupo sends quantities as JSON numbers, and some exceed 2^53 (e.g. 1e18 token supplies).
 * Where the runtime exposes the source text (Node ≥ 21), integers past the safe range become BigInt.
 */
export const parseKupoJson = <T>(text: string): T =>
  JSON.parse(text, (_key, value, context?: { source?: string }) => {
    if (typeof value === 'number' && !Number.isSafeInteger(value) && Number.isInteger(value) && context?.source && /^-?\d+$/.test(context.source)) {
      return BigInt(context.source)
    }
    return value
  })

const readCapped = async (res: Response, maxBytes: number): Promise<string> => {
  if (!res.body) return res.text()

  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw new KupoError(`Kupo response is larger than ${maxBytes} bytes`, 413)
    }
    chunks.push(value)
  }

  return new TextDecoder().decode(Buffer.concat(chunks))
}

/** Every unspent output matching a Kupo pattern, e.g. `{policy_id}.{asset_name}`. */
export const fetchUnspentMatches = async (pattern: string, options: { maxBytes?: number } = {}): Promise<KupoMatch[]> => {
  const url = `${KUPO_API_URL}/matches/${pattern}?unspent`

  for (let attempt = 0; ; attempt++) {
    let res: Response
    try {
      res = await fetch(url, {
        headers: { 'dmtr-api-key': KUPO_API_KEY, accept: 'application/json' },
        signal: AbortSignal.timeout(KUPO_TIMEOUT_MS),
      })
    } catch (error) {
      const timedOut = (error as Error)?.name === 'TimeoutError'
      throw new KupoError(`Kupo request failed: ${(error as Error)?.message}`, timedOut ? 504 : 502)
    }

    if (res.ok) {
      let text: string
      try {
        text = await readCapped(res, options.maxBytes ?? KUPO_MAX_RESPONSE_BYTES)
      } catch (error) {
        if (error instanceof KupoError) throw error
        // The deadline can also hit while the body is still downloading
        const timedOut = ['TimeoutError', 'AbortError'].includes((error as Error)?.name)
        throw new KupoError(`Kupo response failed: ${(error as Error)?.message}`, timedOut ? 504 : 502)
      }
      return parseKupoJson<KupoMatch[]>(text)
    }

    const busy = res.status === 429 || res.status === 503
    if (busy && attempt < KUPO_BUSY_RETRIES) {
      const retryAfter = Number(res.headers.get('retry-after'))
      await sleep(Math.min(retryAfter > 0 ? retryAfter * 1000 : 2_000 * 2 ** attempt, KUPO_MAX_RETRY_AFTER_MS))
      continue
    }

    // Busy after retries is reported as 429 so the routes answer 503 + Retry-After
    throw new KupoError(`Kupo answered ${res.status}`, busy ? 429 : res.status)
  }
}
