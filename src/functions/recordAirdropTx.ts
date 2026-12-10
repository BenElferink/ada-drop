import type {
  AirdropCompleteResponse,
  AirdropMethodCode,
  AirdropTxRecordResponse,
  AirdropWriteErrorResponse,
  AirdropWriteTokenResponse,
} from '@/@types'
import { sleep as defaultSleep } from './sleep'

// Browser side of the /api/airdrops write routes (#54): the server verifies every tx on-chain before storing it.

export interface RecordOptions {
  /** Give up after this long (default 10 minutes: a tx normally reaches the chain within a few). */
  timeoutMs?: number
  sleep?: (ms: number) => Promise<unknown>
  fetch?: typeof fetch
  /** The creator wallet's write token (#135, see airdropWriteProof.ts), sent as `Authorization: Bearer`. */
  writeToken?: string
}

/** The server refused the request (4xx other than 429, or a 503 marked `db_unavailable`): retrying won't help. */
export class AirdropRecordError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/** The server still answered 202 (the TX isn't on chain, or not indexed yet) when the timeout ran out. */
export class AirdropTxNotOnChainError extends Error {
  constructor() {
    super('Could not record airdrop: transaction not on-chain yet')
  }
}

const RETRY_FALLBACK_SECONDS = 5

const retryAfterSeconds = (res: Response, body: unknown): number => {
  const fromBody = (body as { retryAfter?: unknown } | null)?.retryAfter
  if (typeof fromBody === 'number' && fromBody > 0) return fromBody
  const header = Number(res.headers.get('Retry-After'))
  return header > 0 ? header : RETRY_FALLBACK_SECONDS
}

/**
 * POST JSON, retrying network errors, 429, 5xx and 202 (not done yet) after the server's
 * Retry-After until `timeoutMs`. Other 4xx throw AirdropRecordError at once.
 */
const postUntilDone = async <T>(url: string, payload: unknown, options: RecordOptions = {}): Promise<T> => {
  const { timeoutMs = 10 * 60_000, sleep = defaultSleep, fetch: doFetch = fetch, writeToken } = options
  const started = Date.now()
  let waited = 0 // counted too, so an injected sleep that doesn't pass real time still ends
  let lastError = 'timed out'
  let notOnChain = false

  for (;;) {
    let waitSeconds = RETRY_FALLBACK_SECONDS
    try {
      const res = await doFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(writeToken ? { Authorization: `Bearer ${writeToken}` } : {}) },
        body: JSON.stringify(payload),
      })
      const body = await res.json().catch(() => null)

      if (res.status === 200 || res.status === 201) return body as T

      const error = body as AirdropWriteErrorResponse | null
      const message = error?.error || `HTTP ${res.status}`
      if (res.status >= 400 && res.status < 500 && res.status !== 429) throw new AirdropRecordError(res.status, message)
      if (error?.code === 'db_unavailable') throw new AirdropRecordError(res.status, message)

      notOnChain = res.status === 202
      lastError = notOnChain ? 'transaction not on-chain yet' : message
      waitSeconds = retryAfterSeconds(res, body)
    } catch (error) {
      if (error instanceof AirdropRecordError) throw error
      notOnChain = false
      lastError = error instanceof Error ? error.message : String(error)
    }

    const elapsed = Math.max(Date.now() - started, waited)
    if (elapsed + waitSeconds * 1000 > timeoutMs) throw notOnChain ? new AirdropTxNotOnChainError() : new Error(`Could not record airdrop: ${lastError}`)
    await sleep(waitSeconds * 1000)
    waited += waitSeconds * 1000
  }
}

/**
 * Checks a wallet's write token with the server (#135). Resolves with its stake key and when it
 * expires; rejects (AirdropRecordError 401) if the server refuses it. Stores nothing.
 */
export const checkAirdropWriteToken = async (writeToken: string, options?: Omit<RecordOptions, 'writeToken'>): Promise<AirdropWriteTokenResponse> =>
  postUntilDone<AirdropWriteTokenResponse>('/api/airdrops', {}, { ...options, writeToken })

/** Which airdrop a tx is recorded in: its id (see newAirdropId), and the token and method it pays. */
export interface AirdropTarget {
  id: string
  tokenId: string
  method: AirdropMethodCode | null
}

/**
 * Records one submitted payout tx and the recipients it paid, with its creator's `options.writeToken`.
 * Resolves once the server has verified the tx on-chain and stored it (or had it already); rejects if
 * the tx doesn't match the claim or the token is refused. The airdrop's first recorded tx creates it.
 */
export const recordAirdropTx = async (
  airdrop: AirdropTarget,
  txHash: string,
  recipients: { stakeKey: string; quantity: number | string }[],
  options?: RecordOptions,
): Promise<void> => {
  await postUntilDone<AirdropTxRecordResponse>(
    `/api/airdrops/${encodeURIComponent(airdrop.id)}/txs`,
    {
      tokenId: airdrop.tokenId,
      method: airdrop.method,
      txHash,
      recipients: recipients.map(({ stakeKey, quantity }) => ({
        stakeKey,
        qty: typeof quantity === 'string' ? quantity : BigInt(Math.trunc(quantity)).toString(),
      })),
    },
    options,
  )
}

/** Marks the airdrop completed (after its last tx is recorded), with `options.writeToken`. */
export const completeAirdropRecord = async (airdropId: string, options?: RecordOptions): Promise<void> => {
  await postUntilDone<AirdropCompleteResponse>(`/api/airdrops/${encodeURIComponent(airdropId)}/complete`, {}, options)
}
