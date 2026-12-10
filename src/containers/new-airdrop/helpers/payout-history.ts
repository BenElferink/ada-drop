/**
 * Paid TXs the airdrop history (#54) couldn't record yet, kept apart from a payout's saved state so
 * finishing or starting over doesn't lose them (M4, #155). Each keeps its own airdrop id and payer:
 * a retry records it there, never under another wallet's record, with that payer's write token
 * from when it connected (#135). Retried on every load and whenever a wallet connects. A batch whose
 * payer has no live token in this browser waits until that wallet connects again; it is never
 * dropped for that.
 */
import { newAirdropId } from '@/functions/airdropWriteProof'
import { AirdropRecordError, completeAirdropRecord, recordAirdropTx } from '@/functions/recordAirdropTx'
import { isTokenRefusal, refuseWalletProof, walletWriteToken } from '@/containers/connect-wallet/write-token'
import type { PaidBatch } from './payout-store'

export type PendingHistoryBatch = PaidBatch & {
  tokenId: string
  /** The payout finished: once its record has every TX, it is marked complete. */
  complete?: boolean
  /** One payout's batches, kept together. */
  payout?: string
}

/** Status codes worth trying again later: the request may succeed then. */
const RETRYABLE = new Set([408, 425, 429])
/** The payer's token was refused (expired meanwhile, or not accepted): wait for it to connect again (#135). */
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

type Deps = {
  record?: typeof recordAirdropTx
  completeRecord?: typeof completeAirdropRecord
  timeoutMs?: number
  /** A payer's live write token in this browser, or null. */
  tokenFor?: (stakeKey: string) => string | null
  /** The server refused a payer's token (401/403): forget it, so that wallet signs again (#177). */
  refuseToken?: (stakeKey: string, token: string, reason: string) => void
}

/**
 * Records the kept batches, each under its own airdrop id with its payer's write token, then
 * completes the records of finished payouts that have none left. A batch whose payer has no live
 * token here, or whose token is refused (401/403), waits for that wallet to connect again. One the
 * server refuses for good (other 4xx but 408/425/429) is dropped; one that failed otherwise
 * (offline, 5xx, rate limit) stays for the next load. One tab at a time.
 */
export const retryPendingHistory = async ({
  record = recordAirdropTx,
  completeRecord = completeAirdropRecord,
  timeoutMs = 60_000,
  tokenFor = (stakeKey) => walletWriteToken(stakeKey),
  refuseToken = refuseWalletProof,
}: Deps = {}) => {
  const run = async () => {
    const pending = loadPendingHistory()
    if (!pending.length) return
    const done = new Set<string>()
    // batches kept before #135 may have no airdrop yet: one new id per payout and payer, kept with them
    const newIds = new Map<string, string>()
    const toComplete = new Map<string, { writeToken: string; creator: string }>()
    for (const batch of pending) {
      const claimed = batch.recipients.filter((r) => r.stakeKey !== batch.creator)
      if (!claimed.length) {
        done.add(batch.txHash)
        continue
      }
      // a payer whose token was refused above has none left: its other batches wait too
      const writeToken = batch.creator ? tokenFor(batch.creator) : null
      if (!writeToken || !batch.creator) continue
      const group = JSON.stringify([batch.payout ?? batch.txHash, batch.creator])
      const id = batch.airdropId ?? newIds.get(group) ?? newAirdropId()
      if (!batch.airdropId) newIds.set(group, id)
      try {
        await record({ id, tokenId: batch.tokenId, method: batch.method ?? null }, batch.txHash, claimed, { timeoutMs, writeToken })
        done.add(batch.txHash)
        if (batch.complete) toComplete.set(id, { writeToken, creator: batch.creator })
      } catch (error) {
        console.error('Error recording airdrop tx (retry):', batch.txHash, error)
        if (isTokenRefusal(error)) refuseToken(batch.creator, writeToken, error.message)
        // refused for good (4xx, e.g. already recorded elsewhere): dropped, and its record may still complete
        if (error instanceof AirdropRecordError && error.status >= 400 && error.status < 500 && !RETRYABLE.has(error.status) && !NEEDS_PROOF.has(error.status)) {
          done.add(batch.txHash)
          if (batch.complete) toComplete.set(id, { writeToken, creator: batch.creator })
        }
      }
    }
    // a batch kept meanwhile by another payout stays as it was
    const left = loadPendingHistory()
      .filter((b) => !done.has(b.txHash))
      .map((b) => {
        const id = newIds.get(JSON.stringify([b.payout ?? b.txHash, b.creator]))
        return !b.airdropId && id ? { ...b, airdropId: id } : b
      })
    savePendingHistory(left)
    for (const [id, { writeToken, creator }] of toComplete) {
      if (left.some((b) => b.airdropId === id)) continue
      await completeRecord(id, { timeoutMs, writeToken }).catch((error) => {
        console.error('Error completing airdrop record:', error)
        if (isTokenRefusal(error)) refuseToken(creator, writeToken, error.message)
      })
    }
  }
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (!locks) return run()
  const ran = await locks.request('ada-drop:payout-history', { ifAvailable: true }, async (lock) => {
    if (lock) await run()
    return !!lock
  })
  // another retry holds it (a wallet connected meanwhile, say): run once after it, not stacked
  if (ran || queuedRetry) return
  queuedRetry = true
  try {
    await locks.request('ada-drop:payout-history', async () => {
      // from here a new caller queues again: this run may start before its batches were kept
      queuedRetry = false
      await run()
    })
  } catch (error) {
    queuedRetry = false
    throw error
  }
}

let queuedRetry = false
