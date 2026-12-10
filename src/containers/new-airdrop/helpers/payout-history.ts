/**
 * Paid TXs the airdrop history (#54) couldn't record yet, kept apart from a payout's saved state so
 * finishing or starting over doesn't lose them (M4, #155). Each keeps its own airdrop id and payer:
 * a retry records it there, never under another wallet's record. Retried on every load.
 */
import { AirdropRecordError, completeAirdropRecord, createAirdropRecord, recordAirdropTx } from '@/functions/recordAirdropTx'
import type { PaidBatch } from './payout-store'

export type PendingHistoryBatch = PaidBatch & {
  tokenId: string
  /** The payout finished: once its record has every TX, it is marked complete. */
  complete?: boolean
  /** One payout's batches: a record created for them is never shared with another payout's. */
  payout?: string
}

/** Status codes worth trying again later: the request may succeed then. */
const RETRYABLE = new Set([408, 425, 429])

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

type Deps = {
  create?: typeof createAirdropRecord
  record?: typeof recordAirdropTx
  completeRecord?: typeof completeAirdropRecord
  timeoutMs?: number
}

/**
 * Records the kept batches, each under its own airdrop id (or a record created for its payer),
 * then completes the records of finished payouts that have none left. A batch the server refuses
 * for good (4xx but 408/425/429) is dropped; one that failed otherwise (offline, 5xx, rate limit) stays for the next load, with
 * the record created for it. One tab at a time.
 */
export const retryPendingHistory = async ({ create = createAirdropRecord, record = recordAirdropTx, completeRecord = completeAirdropRecord, timeoutMs = 60_000 }: Deps = {}) => {
  const run = async () => {
    const pending = loadPendingHistory()
    if (!pending.length) return
    const created = new Map<string, string>()
    const groupOf = (b: PendingHistoryBatch) => `${b.payout ?? ''}:${b.creator}:${b.tokenId}`
    const tried = new Set(pending.map((b) => b.txHash))
    const done = new Set<string>()
    const toComplete = new Set<string>()
    for (const batch of pending) {
      const claimed = batch.recipients.filter((r) => r.stakeKey !== batch.creator)
      let id = batch.airdropId ?? (batch.creator ? created.get(groupOf(batch)) : undefined) ?? null
      try {
        if (!id && claimed.length) {
          if (!batch.creator) throw new AirdropRecordError(400, 'no payer to create a record for')
          id = await create({ creatorStakeKey: batch.creator, tokenId: batch.tokenId, method: batch.method ?? null }, { timeoutMs })
          created.set(groupOf(batch), id)
        }
        if (id && claimed.length) await record(id, batch.txHash, claimed, { timeoutMs })
        done.add(batch.txHash)
        if (id && batch.complete) toComplete.add(id)
      } catch (error) {
        console.error('Error recording airdrop tx (retry):', batch.txHash, error)
        // refused for good (4xx, e.g. already recorded elsewhere): dropped, and its record may still complete
        if (error instanceof AirdropRecordError && error.status >= 400 && error.status < 500 && !RETRYABLE.has(error.status)) {
          done.add(batch.txHash)
          if (id && batch.complete) toComplete.add(id)
        }
      }
    }
    // a batch kept meanwhile by another payout stays as it was; a record created here is kept with
    // the batches it was created for
    const left = loadPendingHistory()
      .filter((b) => !done.has(b.txHash))
      .map((b) => (tried.has(b.txHash) && !b.airdropId && b.creator && created.has(groupOf(b)) ? { ...b, airdropId: created.get(groupOf(b))! } : b))
    savePendingHistory(left)
    for (const id of toComplete) {
      if (left.some((b) => b.airdropId === id)) continue
      await completeRecord(id, { timeoutMs }).catch((error) => console.error('Error completing airdrop record:', error))
    }
  }
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (!locks) return run()
  await locks.request('ada-drop:payout-history', { ifAvailable: true }, async (lock) => {
    if (lock) await run()
  })
}
