/**
 * Paid TXs the airdrop history (#54) couldn't record yet, kept apart from a payout's saved state so
 * finishing or starting over doesn't lose them (M4, #155). Each keeps its own airdrop id, payer and
 * the payer's write token (#135): a retry records it there, never under another wallet's record.
 * Retried on every load. A batch without a usable token (none, declined, expired, or refused)
 * waits until its payer proves the airdrop again (`proveWaitingHistory`, offered when that wallet
 * opens a new airdrop); it is never dropped for that.
 */
import { AirdropRecordError, completeAirdropRecord, recordAirdropTx } from '@/functions/recordAirdropTx'
import type { PaidBatch } from './payout-store'
import { proveCreator, writeTokenClaim, writeTokenLive, type DataSigningApi, type ProofResult } from './payout-proof'

export type PendingHistoryBatch = PaidBatch & {
  tokenId: string
  /** The payout finished: once its record has every TX, it is marked complete. */
  complete?: boolean
  /** One payout's batches, kept together. */
  payout?: string
  /** Set when it can't be recorded until its payer proves the airdrop again (#135). */
  needsProof?: boolean
}

/** Status codes worth trying again later: the request may succeed then. */
const RETRYABLE = new Set([408, 425, 429])
/** The write token is missing, expired or not the payer's: wait for a new proof (#135). */
const NEEDS_PROOF = new Set([401, 403])

const KEY = 'ada-drop:payout-history:v1'

const storage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export const loadPendingHistory = (): PendingHistoryBatch[] => {
  try {
    const list = JSON.parse(storage()?.getItem(KEY) ?? '[]')
    return Array.isArray(list) ? list.filter((b) => typeof b?.txHash === 'string' && Array.isArray(b.recipients)) : []
  } catch {
    return []
  }
}

const savePendingHistory = (list: readonly PendingHistoryBatch[]) => {
  try {
    if (list.length) storage()?.setItem(KEY, JSON.stringify(list))
    else storage()?.removeItem(KEY)
  } catch {
    // storage full or blocked: nothing more can be kept
  }
}

/** Keeps a finished (or discarded) payout's unrecorded batches; one entry per TX. */
export const keepPendingHistory = (tokenId: string, batches: readonly PaidBatch[], complete = true) => {
  if (!batches.length) return
  const list = loadPendingHistory()
  const have = new Set(list.map((b) => b.txHash))
  const payout = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  for (const b of batches) {
    if (have.has(b.txHash)) continue
    list.push({ ...b, recipients: [...b.recipients], tokenId, complete, payout })
    have.add(b.txHash)
  }
  savePendingHistory(list)
}

/** The batch's write token if it may still work for its airdrop, else null. */
const usableToken = (b: PendingHistoryBatch, now: number): string | null => {
  const claim = writeTokenClaim(b.writeToken)
  if (!b.airdropId || !claim || claim.airdropId !== b.airdropId || (b.creator && claim.creatorStakeKey !== b.creator)) return null
  return writeTokenLive(b.writeToken, 0, now) && !b.needsProof ? b.writeToken! : null
}

/** Kept batches paid by `creator` that can't be recorded until it proves their airdrop again. */
export const waitingForProof = (creator: string, now = Date.now()): PendingHistoryBatch[] =>
  loadPendingHistory().filter((b) => b.creator === creator && !usableToken(b, now) && b.recipients.some((r) => r.stakeKey !== b.creator))

/**
 * Asks `creator`'s wallet to prove each airdrop its waiting batches belong in (one prompt per
 * airdrop; a batch with no airdrop yet gets one per payout), then records them. Stops at the
 * first prompt the wallet declines. Returns how many batches got a new token.
 */
export const proveWaitingHistory = async (
  api: DataSigningApi,
  creator: string,
  site: string,
  { prove = proveCreator, retry = retryPendingHistory }: { prove?: typeof proveCreator; retry?: () => Promise<void> } = {},
): Promise<{ proven: number; failed: ProofResult | null }> => {
  const groups = new Map<string, PendingHistoryBatch[]>()
  for (const b of waitingForProof(creator)) {
    const key = JSON.stringify([b.airdropId ?? `payout:${b.payout ?? b.txHash}`, b.tokenId, b.method ?? null])
    groups.set(key, [...(groups.get(key) ?? []), b])
  }
  let proven = 0
  let failed: ProofResult | null = null
  for (const batches of groups.values()) {
    const [first] = batches
    const result = await prove(
      api,
      { creatorStakeKey: creator, tokenId: first.tokenId, method: first.method ?? null, site },
      { airdropId: first.airdropId ?? null, writeToken: first.writeToken ?? null },
      { reuse: false },
    )
    if (!result.ok) {
      failed = result
      break
    }
    const hashes = new Set(batches.map((b) => b.txHash))
    savePendingHistory(
      loadPendingHistory().map((b) =>
        hashes.has(b.txHash) ? { ...b, airdropId: result.auth.airdropId, writeToken: result.auth.writeToken, needsProof: false } : b,
      ),
    )
    proven += batches.length
  }
  if (proven) await retry()
  return { proven, failed }
}

type Deps = {
  record?: typeof recordAirdropTx
  completeRecord?: typeof completeAirdropRecord
  timeoutMs?: number
  now?: () => number
}

/**
 * Records the kept batches, each under its own airdrop id with its payer's write token, then
 * completes the records of finished payouts that have none left. A batch the server refuses for
 * good (4xx but 401/403/408/425/429) is dropped; one without a usable token, or refused as
 * unauthorized, waits for a new proof (`needsProof`); one that failed otherwise (offline, 5xx,
 * rate limit) stays for the next load. One tab at a time.
 */
export const retryPendingHistory = async ({ record = recordAirdropTx, completeRecord = completeAirdropRecord, timeoutMs = 60_000, now = Date.now }: Deps = {}) => {
  const run = async () => {
    const pending = loadPendingHistory()
    if (!pending.length) return
    // the token each batch had when this run read it: a batch proven again meanwhile keeps its new one
    const seenToken = new Map(pending.map((b) => [b.txHash, b.writeToken ?? null]))
    const done = new Set<string>()
    const waiting = new Set<string>()
    const toComplete = new Map<string, string>()
    for (const batch of pending) {
      const claimed = batch.recipients.filter((r) => r.stakeKey !== batch.creator)
      const id = batch.airdropId ?? null
      if (!claimed.length) {
        done.add(batch.txHash)
        continue
      }
      const writeToken = usableToken(batch, now())
      if (!id || !writeToken) {
        waiting.add(batch.txHash)
        continue
      }
      try {
        await record(id, batch.txHash, claimed, { timeoutMs, writeToken })
        done.add(batch.txHash)
        if (batch.complete) toComplete.set(id, writeToken)
      } catch (error) {
        console.error('Error recording airdrop tx (retry):', batch.txHash, error)
        if (error instanceof AirdropRecordError && NEEDS_PROOF.has(error.status)) waiting.add(batch.txHash)
        // refused for good (4xx, e.g. already recorded elsewhere): dropped, and its record may still complete
        else if (error instanceof AirdropRecordError && error.status >= 400 && error.status < 500 && !RETRYABLE.has(error.status)) {
          done.add(batch.txHash)
          if (batch.complete) toComplete.set(id, writeToken)
        }
      }
    }
    // a batch kept meanwhile by another payout stays as it was
    const left = loadPendingHistory()
      .filter((b) => !done.has(b.txHash))
      .map((b) => (waiting.has(b.txHash) && !b.needsProof && (b.writeToken ?? null) === seenToken.get(b.txHash) ? { ...b, needsProof: true } : b))
    savePendingHistory(left)
    for (const [id, writeToken] of toComplete) {
      if (left.some((b) => b.airdropId === id)) continue
      await completeRecord(id, { timeoutMs, writeToken }).catch((error) => console.error('Error completing airdrop record:', error))
    }
  }
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (!locks) return run()
  await locks.request('ada-drop:payout-history', { ifAvailable: true }, async (lock) => {
    if (lock) await run()
  })
}
