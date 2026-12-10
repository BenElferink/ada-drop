/**
 * Paid TXs the airdrop history (#54) couldn't record yet, kept apart from a payout's saved state so
 * finishing or starting over doesn't lose them (M4, #155). Each keeps its own airdrop id and payer:
 * a retry records it there, never under another wallet's record, with that payer's write token
 * from when it connected (#135). Retried on every load and whenever a wallet connects. A batch whose
 * payer has no live token in this browser waits until that wallet connects again; it is never
 * dropped for that.
 */
import type { AirdropMethodCode } from '@/@types'
import { newAirdropId } from '@/functions/airdropWriteProof'
import { AirdropRecordError, AirdropTxNotOnChainError, completeAirdropRecord, recordAirdropTx } from '@/functions/recordAirdropTx'
import { isTokenRefusal, refuseWalletProof, walletWriteToken } from '@/containers/connect-wallet/write-token'
import type { PaidBatch } from './payout-store'

export type PendingHistoryBatch = PaidBatch & {
  tokenId: string
  /** The payout finished: once its record has every TX, it is marked complete. */
  complete?: boolean
  /** One payout's batches, kept together. */
  payout?: string
  /** When it was kept (ms): an `unconfirmed` batch is checked on chain from then on (#178). */
  keptAt?: number
}

/**
 * An `unconfirmed` batch is kept by a payout started over only once nothing it sent can land (TTL
 * plus grace): if its TX still isn't on chain this long after that, it never landed and is dropped.
 */
export const UNCONFIRMED_DROP_AFTER_MS = 30 * 60_000

/** Status codes worth trying again later: the request may succeed then. */
const RETRYABLE = new Set([408, 425, 429])
/** The payer's token was refused (expired meanwhile, or not accepted): wait for it to connect again (#135). */
const NEEDS_PROOF = new Set([401, 403])

const KEY = 'ada-drop:payout-history:v1'
/** Airdrop records whose `/complete` hasn't gone through yet (#178). */
const COMPLETE_KEY = 'ada-drop:payout-history-complete:v1'

/** Refused for good: a 4xx other than a token refusal or a "try later" status. */
const refusedForGood = (error: unknown) =>
  error instanceof AirdropRecordError && error.status >= 400 && error.status < 500 && !RETRYABLE.has(error.status) && !NEEDS_PROOF.has(error.status)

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

/**
 * Keeps a finished (or discarded) payout's unrecorded batches; one entry per TX. One whose TX this
 * page never saw confirmed stays `unconfirmed`: the retry records it if the chain has it, and drops
 * it once it is clearly off chain (#178).
 */
export const keepPendingHistory = (tokenId: string, batches: readonly PaidBatch[], complete = true, now = Date.now()) => {
  if (!batches.length) return
  const list = loadPendingHistory()
  const have = new Set(list.map((b) => b.txHash))
  const payout = `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  for (const b of batches) {
    if (have.has(b.txHash)) continue
    list.push({ ...b, recipients: [...b.recipients], tokenId, complete, payout, keptAt: now })
    have.add(b.txHash)
  }
  savePendingHistory(list)
}

/** An airdrop record to mark completed, with the wallet whose token may do it. */
export type PendingCompletion = { airdropId: string; creator: string }

export const loadPendingCompletions = (): PendingCompletion[] => {
  try {
    const list = JSON.parse(storage()?.getItem(COMPLETE_KEY) ?? '[]')
    return Array.isArray(list) ? list.filter((c) => typeof c?.airdropId === 'string' && typeof c?.creator === 'string') : []
  } catch {
    return []
  }
}

const savePendingCompletions = (list: readonly PendingCompletion[]) => {
  try {
    if (list.length) storage()?.setItem(COMPLETE_KEY, JSON.stringify(list))
    else storage()?.removeItem(COMPLETE_KEY)
  } catch {
    // storage full or blocked: nothing more can be kept
  }
}

/** Keeps a record whose `/complete` failed, to try again on the next load (#178). */
export const keepPendingCompletion = (c: PendingCompletion) => {
  const list = loadPendingCompletions()
  if (!list.some((x) => x.airdropId === c.airdropId)) savePendingCompletions([...list, { airdropId: c.airdropId, creator: c.creator }])
}

type Deps = {
  record?: typeof recordAirdropTx
  completeRecord?: typeof completeAirdropRecord
  timeoutMs?: number
  /** A payer's live write token in this browser, or null. */
  tokenFor?: (stakeKey: string) => string | null
  /** The server refused a payer's token (401/403): forget it, so that wallet signs again (#177). */
  refuseToken?: (stakeKey: string, token: string, reason: string) => void
  now?: () => number
}

/**
 * Marks a record completed with its creator's token. `done`: completed, or refused for good (a
 * 409: nothing to retry). `kept`: no token here, a refused token (forgotten, #177), or a failure
 * worth retrying; the caller keeps it for later.
 */
const completeWith = async (
  c: PendingCompletion,
  { completeRecord, timeoutMs, tokenFor, refuseToken }: Required<Pick<Deps, 'completeRecord' | 'tokenFor' | 'refuseToken'>> & { timeoutMs?: number },
): Promise<'done' | 'kept'> => {
  const writeToken = tokenFor(c.creator)
  if (!writeToken) return 'kept'
  try {
    await completeRecord(c.airdropId, { timeoutMs, writeToken })
    return 'done'
  } catch (error) {
    console.error('Error completing airdrop record:', c.airdropId, error)
    if (isTokenRefusal(error)) refuseToken(c.creator, writeToken, error.message)
    return refusedForGood(error) ? 'done' : 'kept'
  }
}

/**
 * Records the kept batches, each under its own airdrop id with its payer's write token, then
 * completes the records of finished payouts that have none left, and those whose `/complete`
 * failed before (#178). A batch or completion whose payer has no live token here, or whose token
 * is refused (401/403), waits for that wallet to connect again. One the server refuses for good
 * (other 4xx but 408/425/429) is dropped; one that failed otherwise (offline, 5xx, rate limit)
 * stays for the next load. One tab at a time. Resolves with how many batches and completions the
 * server stored, so a list can refresh once they landed (#201); 0 when another tab's retry ran it.
 */
export const retryPendingHistory = async ({
  record = recordAirdropTx,
  completeRecord = completeAirdropRecord,
  timeoutMs = 60_000,
  tokenFor = (stakeKey) => walletWriteToken(stakeKey),
  refuseToken = refuseWalletProof,
  now = Date.now,
}: Deps = {}): Promise<number> => {
  const run = async (): Promise<number> => {
    const pending = loadPendingHistory()
    if (!pending.length && !loadPendingCompletions().length) return 0
    let stored = 0
    const done = new Set<string>()
    // batches kept before #135 may have no airdrop yet: one new id per payout and payer, kept with them
    const newIds = new Map<string, string>()
    const toComplete = new Map<string, PendingCompletion>()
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
        stored += 1
        done.add(batch.txHash)
        if (batch.complete) toComplete.set(id, { airdropId: id, creator: batch.creator })
      } catch (error) {
        console.error('Error recording airdrop tx (retry):', batch.txHash, error)
        if (isTokenRefusal(error)) refuseToken(batch.creator, writeToken, error.message)
        // a TX this page never saw confirmed, still not on chain well after it could land: it never did
        const offChain = error instanceof AirdropTxNotOnChainError && batch.unconfirmed && now() - (batch.keptAt ?? 0) > UNCONFIRMED_DROP_AFTER_MS
        // refused for good (4xx, e.g. already recorded elsewhere): dropped, and its record may still complete
        if (refusedForGood(error) || offChain) {
          done.add(batch.txHash)
          if (batch.complete) toComplete.set(id, { airdropId: id, creator: batch.creator })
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
    // completions that failed before, then the ones just due; a record with batches left waits
    for (const c of toComplete.values()) keepPendingCompletion(c)
    const finished = new Set<string>()
    for (const c of loadPendingCompletions()) {
      if (left.some((b) => b.airdropId === c.airdropId)) continue
      if ((await completeWith(c, { completeRecord, timeoutMs, tokenFor, refuseToken })) === 'done') finished.add(c.airdropId)
    }
    // a completion kept meanwhile by another payout stays as it was
    savePendingCompletions(loadPendingCompletions().filter((c) => !finished.has(c.airdropId)))
    return stored + finished.size
  }
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (!locks) return run()
  const ran = await locks.request('ada-drop:payout-history', { ifAvailable: true }, async (lock) => (lock ? run() : null))
  // another retry holds it (a wallet connected meanwhile, say): run once after it, not stacked
  if (ran !== null) return ran
  if (queuedRetry) return 0
  queuedRetry = true
  try {
    return await locks.request('ada-drop:payout-history', async () => {
      // from here a new caller queues again: this run may start before its batches were kept
      queuedRetry = false
      return run()
    })
  } catch (error) {
    queuedRetry = false
    throw error
  }
}

let queuedRetry = false

export type HistoryQueueOptions = {
  tokenId: string
  /** The airdrop's method code, for batches saved without one. */
  method: AirdropMethodCode | null
  /** The run's history batches saved with the payout (its `unrecorded`), confirmed or not. */
  batches: readonly PaidBatch[]
  /** Saves them with the payout, so a reload keeps them (#178). */
  save: (batches: readonly PaidBatch[]) => void
  /** The wallet paying now: its batches go in this run's record. */
  payer: () => string | null
  /** This run's record id (null before its first recorded TX), and where a new one is kept. */
  airdropId: () => string | null
  setAirdropId: (id: string) => void
}

export type HistoryQueue = ReturnType<typeof createHistoryQueue>

/**
 * A payout run's airdrop-history writes (#54, #178). Each batch is saved with the payout when its
 * TX is submitted, recorded only once that TX is in a block, and removed once the server stored it.
 * A batch whose TX the run proved off chain is dropped. Recordings run one at a time, in the
 * background of the payout; `finish` waits for them, retries each one left once, and completes the
 * record (kept for the next load if that fails).
 */
export const createHistoryQueue = (
  o: HistoryQueueOptions,
  {
    record = recordAirdropTx,
    completeRecord = completeAirdropRecord,
    tokenFor = (stakeKey) => walletWriteToken(stakeKey),
    refuseToken = refuseWalletProof,
    newId = newAirdropId,
  }: Omit<Deps, 'timeoutMs' | 'now'> & { newId?: () => string } = {},
) => {
  let list: PaidBatch[] = o.batches.map((b) => ({ ...b, recipients: [...b.recipients] }))
  /** Airdrop ids of other payers' batches (before a takeover), one per payer, so a payout isn't split. */
  const otherIds = new Map<string, string>()
  let queue: Promise<void> = Promise.resolve()
  /** Batches the server refused for good this run: dropped, but not saved. */
  let refused = 0

  const save = () => o.save(list)
  const find = (txHash: string) => list.find((b) => b.txHash === txHash)
  const remove = (txHash: string) => {
    list = list.filter((b) => b.txHash !== txHash)
    save()
  }

  /** The record a batch goes in: its own, this run's (its payer's), or one per other payer. */
  const airdropIdFor = (creator: string): string => {
    const own = creator === o.payer()
    const id = (own ? o.airdropId() : otherIds.get(creator)) ?? newId()
    if (own) {
      if (o.airdropId() !== id) o.setAirdropId(id)
    } else otherIds.set(creator, id)
    return id
  }

  const recordOne = async (txHash: string, timeoutMs?: number) => {
    const batch = find(txHash)
    if (!batch || batch.unconfirmed) return
    const creator = batch.creator ?? o.payer()
    // a payout to the creator's own wallet can't be told apart from change, so it isn't claimed
    const claimed = batch.recipients.filter((r) => r.stakeKey !== creator)
    if (!claimed.length) return remove(txHash)
    // only its creator's token, and only while that wallet's is live in this browser: else it waits
    const writeToken = creator ? tokenFor(creator) : null
    if (!creator || !writeToken) return
    if (!batch.airdropId || !batch.creator) {
      batch.airdropId ??= airdropIdFor(creator)
      batch.creator = creator
      save()
    }
    try {
      await record({ id: batch.airdropId, tokenId: o.tokenId, method: batch.method ?? o.method }, txHash, claimed, { timeoutMs, writeToken })
      console.log('Airdrop tx recorded', batch.airdropId, txHash)
      remove(txHash)
    } catch (error) {
      console.error('Error recording airdrop tx:', txHash, error)
      // a refused token is forgotten: kept until that wallet connects and signs again (#177)
      if (isTokenRefusal(error)) refuseToken(creator, writeToken, error.message)
      else if (refusedForGood(error)) {
        refused += 1
        remove(txHash)
      }
    }
  }

  const confirm = (txHash: string) => {
    const batch = find(txHash)
    if (!batch) return
    if (batch.unconfirmed) {
      delete batch.unconfirmed
      save()
    }
    queue = queue.then(() => recordOne(txHash)).catch((error) => console.error('Error recording airdrop tx:', txHash, error))
  }

  return {
    /** What is left to record, confirmed or not. */
    get batches(): readonly PaidBatch[] {
      return list
    },

    /** A TX was submitted: its batch is saved now, so a reload can't lose it. Nothing is recorded yet. */
    submitted: (txHash: string, recipients: PaidBatch['recipients']) => {
      if (find(txHash)) return
      const creator = o.payer()
      // its record is chosen now, as its payer's: a takeover later can't split that payer's record
      const airdropId = creator ? airdropIdFor(creator) : null
      list = [
        ...list,
        {
          txHash,
          recipients: recipients.map(({ stakeKey, quantity }) => ({ stakeKey, quantity })),
          ...(creator ? { creator, airdropId } : {}),
          method: o.method,
          unconfirmed: true,
        },
      ]
      save()
    },

    /** The TX is in a block: its batch is recorded, in the background. */
    confirmed: confirm,

    /**
     * After a run: a batch whose TX is in a block (`landed`) is recorded; one whose TX can't land
     * any more (neither landed nor among the TXs that `mayLand`) is dropped: the run proved it off chain.
     */
    settle: ({ landed, mayLand }: { landed: ReadonlySet<string>; mayLand: ReadonlySet<string> }) => {
      for (const b of [...list]) {
        if (!b.unconfirmed) continue
        if (landed.has(b.txHash)) confirm(b.txHash)
        else if (!mayLand.has(b.txHash)) remove(b.txHash)
      }
    },

    /**
     * Waits for the recordings, retries each confirmed batch left once, then (with `complete`, and
     * nothing left) completes the record; a completion that fails is kept for the next load.
     * Resolves with how many TXs aren't saved to the history.
     */
    finish: async (complete: boolean): Promise<number> => {
      await queue
      for (const b of list.filter((x) => !x.unconfirmed)) await recordOne(b.txHash, 2 * 60_000)
      const airdropId = o.airdropId()
      const creator = o.payer()
      if (complete && airdropId && creator) {
        const c = { airdropId, creator }
        // a record with batches left (its own, kept for the next load) completes after them there
        const waits = list.some((b) => b.airdropId === airdropId || !b.airdropId)
        if (waits || (await completeWith(c, { completeRecord, timeoutMs: 2 * 60_000, tokenFor, refuseToken })) === 'kept') keepPendingCompletion(c)
      }
      const left = list.filter((b) => !b.unconfirmed).length + refused
      refused = 0
      return left
    },
  }
}
