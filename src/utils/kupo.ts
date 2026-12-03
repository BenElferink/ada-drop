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

/** Opens `/matches/{pattern}?unspent`, retrying busy answers. Errors are KupoErrors with chain-style status codes. */
const requestMatches = async (pattern: string): Promise<Response> => {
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

    if (res.ok) return res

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

/** A failure while the body downloads: the deadline (504) or a broken connection (502). */
const bodyError = (error: unknown): KupoError => {
  if (error instanceof KupoError) return error
  const timedOut = ['TimeoutError', 'AbortError'].includes((error as Error)?.name)
  return new KupoError(`Kupo response failed: ${(error as Error)?.message}`, timedOut ? 504 : 502)
}

/** Every unspent output matching a Kupo pattern, e.g. `{policy_id}.{asset_name}`. */
export const fetchUnspentMatches = async (pattern: string, options: { maxBytes?: number } = {}): Promise<KupoMatch[]> => {
  const res = await requestMatches(pattern)

  let text: string
  try {
    text = await readCapped(res, options.maxBytes ?? KUPO_MAX_RESPONSE_BYTES)
  } catch (error) {
    throw bodyError(error)
  }
  return parseKupoJson<KupoMatch[]>(text)
}

/** Policy-wide scans can run past 100 MB; streamed, only the time limit bounds them. */
export const KUPO_MAX_STREAM_BYTES = 1024 * 1024 * 1024

/**
 * Splits a JSON array of objects into the text of each top-level object as chunks arrive.
 * Tracks strings and escapes, so braces inside strings don't count. `end()` throws unless the whole
 * array arrived: a body cut short must fail the scan, never pass as a shorter holder list.
 */
export const createJsonArraySplitter = (emit: (objectText: string) => void) => {
  let pending = ''
  let depth = 0
  let inString = false
  let escaped = false
  let opened = false
  let closed = false

  const unexpected = (c: number) => new Error(`Unexpected ${JSON.stringify(String.fromCharCode(c))} in Kupo response`)

  const push = (chunk: string) => {
    let start = depth > 0 ? 0 : -1

    for (let i = 0; i < chunk.length; i++) {
      const c = chunk.charCodeAt(i)

      if (inString) {
        if (escaped) escaped = false
        else if (c === 92) escaped = true // backslash
        else if (c === 34) inString = false // quote
        continue
      }

      if (depth > 0) {
        if (c === 34) inString = true
        else if (c === 123) depth++ // {
        else if (c === 125) {
          // }
          depth--
          if (depth === 0) {
            emit(pending + chunk.slice(start, i + 1))
            pending = ''
            start = -1
          }
        }
        continue
      }

      // between objects: only the array's own brackets, commas and whitespace
      if (c === 32 || c === 10 || c === 13 || c === 9) continue
      if (c === 91 && !opened) opened = true // [
      else if (c === 123 && opened && !closed) {
        // {
        start = i
        depth = 1
      } else if (c === 44 && opened && !closed) continue // ,
      else if (c === 93 && opened && !closed) closed = true // ]
      else throw unexpected(c)
    }

    if (depth > 0) pending += chunk.slice(start === -1 ? 0 : start)
  }

  const end = () => {
    if (!opened || !closed || depth > 0 || inString) throw new Error('Kupo response ended before the end of its list')
  }

  return { push, end }
}

/**
 * Every unspent output matching a Kupo pattern, handed to `onMatch` one at a time as the body
 * streams in, so a policy-wide scan never sits in memory whole. Returns the number of matches.
 */
export const streamUnspentMatches = async (
  pattern: string,
  onMatch: (match: KupoMatch) => void,
  options: { maxBytes?: number } = {}
): Promise<number> => {
  const res = await requestMatches(pattern)
  const maxBytes = options.maxBytes ?? KUPO_MAX_STREAM_BYTES
  let count = 0
  const split = createJsonArraySplitter((text) => {
    onMatch(parseKupoJson<KupoMatch>(text))
    count++
  })

  try {
    if (!res.body) {
      split.push(await res.text())
      split.end()
      return count
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let total = 0

    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new KupoError(`Kupo response is larger than ${maxBytes} bytes`, 413)
      }
      split.push(decoder.decode(value, { stream: true }))
    }
    split.push(decoder.decode())
    split.end()
  } catch (error) {
    throw bodyError(error)
  }

  return count
}
