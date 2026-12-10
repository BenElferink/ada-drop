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
}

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
  for (const b of batches) {
    if (have.has(b.txHash)) continue
    list.push({ ...b, recipients: [...b.recipients], tokenId, complete })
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
 * then completes the records of finished payouts that have them all. A batch the server refuses
 * for good (4xx) is dropped; one that failed otherwise stays for the next load. One tab at a time.
 */
export const retryPendingHistory = async ({ create = createAirdropRecord, record = recordAirdropTx, completeRecord = completeAirdropRecord, timeoutMs = 60_000 }: Deps = {}) => {
  const run = async () => {
    const pending = loadPendingHistory()
    if (!pending.length) return
    const created = new Map<string, string>()
    const done = new Set<string>()
    const toComplete = new Set<string>()
    for (const batch of pending) {
      const claimed = batch.recipients.filter((r) => r.stakeKey !== batch.creator)
      try {
        let id = batch.airdropId ?? null
        if (!id && claimed.length) {
          if (!batch.creator) throw new AirdropRecordError(400, 'no payer to create a record for')
          const group = `${batch.creator}:${batch.tokenId}`
          id = created.get(group) ?? (await create({ creatorStakeKey: batch.creator, tokenId: batch.tokenId, method: batch.method ?? null }, { timeoutMs }))
          created.set(group, id)
        }
        if (id && claimed.length) await record(id, batch.txHash, claimed, { timeoutMs })
        done.add(batch.txHash)
        if (id && batch.complete) toComplete.add(id)
      } catch (error) {
        console.error('Error recording airdrop tx (retry):', batch.txHash, error)
        if (error instanceof AirdropRecordError) done.add(batch.txHash)
      }
    }
    // a batch kept meanwhile by another payout stays
    const left = loadPendingHistory().filter((b) => !done.has(b.txHash))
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
