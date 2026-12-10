import 'server-only'
import type { NextApiRequest } from 'next'
import type { AirdropCompleteResponse, AirdropTxRecordResponse, AirdropWriteTokenResponse } from '@/@types'
import { blockfrostChainTxSource, type ChainTx } from '@/functions/backend/chainTx'
import { CHAIN_BUSY_MESSAGE, CHAIN_BUSY_RETRY_AFTER_SECONDS, isChainNotFoundOrInvalid, isChainRateLimited } from '@/functions/backend/chainError'
import { airdropTokenRow } from '@/functions/backend/airdropTokenRow'
import { verifyAirdropTx } from '@/functions/backend/verifyAirdropTx'
import { sleep } from '@/functions/sleep'
import { WALLETS } from '@/constants'
import { clientIp, HttpError, jsonBody, writeRoute } from '../writeApi'
import type { Db } from '../types'
import { requireWriteToken, type VerifiedWriteClaim } from '../writeAuth'
import {
  AirdropOwnerMismatch,
  completeAirdrop,
  getAirdropRow,
  dbRateLimitWait,
  ownedBy,
  parseTxClaim,
  recordedTxAirdropId,
  recordedTxRecipients,
  recordVerifiedTx,
  sameRecipients,
  tokenExists,
  type AirdropOwner,
} from '../queries/airdropWrites'

/** How long the client should wait before re-posting a tx the chain hasn't indexed yet. */
export const TX_NOT_INDEXED_RETRY_AFTER_SECONDS = 10
// Brief in-request polling before answering 202: a tx usually shows up within seconds of its block.
const TX_LOOKUP_DELAYS_MS = [0, 2_000, 4_000]

const airdropIdParam = (req: NextApiRequest): string => {
  const id = req.query.airdrop_id
  if (typeof id !== 'string' || !id || id.length > 64) throw new HttpError(404, 'Not found')
  return id
}

const chainCall = async <T>(call: () => Promise<T>): Promise<T> => {
  try {
    return await call()
  } catch (error) {
    if (isChainRateLimited(error)) throw new HttpError(503, CHAIN_BUSY_MESSAGE, CHAIN_BUSY_RETRY_AFTER_SECONDS)
    throw error
  }
}

const lookUpTx = async (txHash: string): Promise<ChainTx | null> => {
  for (const delay of TX_LOOKUP_DELAYS_MS) {
    if (delay) await sleep(delay)
    const tx = await chainCall(() => blockfrostChainTxSource.getTxOutputs(txHash))
    if (tx) return tx
  }
  return null
}

/**
 * Chain-backed write calls (tx lookups, token metadata) allowed per minute, counted in the database
 * across all instances (#135): per client IP, per creator stake key, and in total. A write token is
 * free to make, so the per-IP and per-key budgets keep one caller from spending the total.
 */
export const CHAIN_WRITES_PER_MINUTE = { ip: 20, creator: 30, total: 300 }

// Postgres "undefined_table": the database lacks migration 0002 (write_rate_limits).
const isMissingTable = (error: unknown): boolean => {
  const codes = [error, (error as { cause?: unknown })?.cause].map((e) => (e as { code?: unknown } | null)?.code)
  return codes.includes('42P01')
}

/**
 * Seconds to wait before this request may spend chain lookups, or 0. Fails closed: without the
 * counter table it answers 503 (a retry can't help) rather than skipping the limit.
 */
const chainBudgetWait = async (db: Db, req: NextApiRequest, creatorStakeKey: string): Promise<number> => {
  try {
    return await chainBudgetWaitUnchecked(db, req, creatorStakeKey)
  } catch (error) {
    if (isMissingTable(error)) {
      console.error('write_rate_limits is missing: run migration 0002 (#135)')
      throw new HttpError(503, 'Airdrop history is not available on this deployment yet', undefined, 'db_unavailable')
    }
    throw error
  }
}

const chainBudgetWaitUnchecked = async (db: Db, req: NextApiRequest, creatorStakeKey: string): Promise<number> => {
  for (const [bucket, limit] of [
    [`chain-writes:ip:${clientIp(req)}`, CHAIN_WRITES_PER_MINUTE.ip],
    [`chain-writes:creator:${creatorStakeKey}`, CHAIN_WRITES_PER_MINUTE.creator],
    ['chain-writes', CHAIN_WRITES_PER_MINUTE.total],
  ] as const) {
    const wait = await dbRateLimitWait(db, bucket, limit)
    if (wait) return wait
  }
  return 0
}

const ownerOf = (claim: VerifiedWriteClaim): AirdropOwner => ({
  id: claim.airdropId,
  creatorStakeKey: claim.creatorStakeKey,
  tokenId: claim.tokenId,
  method: claim.method,
})

const ID_TAKEN = 'This airdrop id belongs to another airdrop'

// POST /api/airdrops, Authorization: Bearer <write token> → 200 { id, expiresAt }.
// Only checks the creator's proof (#135), so the browser learns before the payout's signing whether
// recording will work. It writes nothing: the airdrop row is created with its first verified tx.
export const checkWriteTokenRoute = writeRoute<AirdropWriteTokenResponse>('check-write-token', 10, async (db, req, res) => {
  const claim = requireWriteToken(req)
  const row = await getAirdropRow(db, claim.airdropId)
  if (row && !ownedBy(row, ownerOf(claim))) throw new HttpError(409, ID_TAKEN)
  res.status(200).json({ id: claim.airdropId, expiresAt: new Date(claim.expiresAt).toISOString() })
})

// POST /api/airdrops/:id/txs { txHash, recipients: [{ stakeKey, qty }] }, Authorization: Bearer <write token>
// → 201 recorded · 200 already recorded · 202 not on-chain yet (retry after Retry-After seconds)
// · 401 no valid write token for this airdrop · 422 the tx doesn't match the claim (nothing stored)
// · 409 the tx is recorded under another airdrop or with other recipients, the airdrop is legacy, or
// its id is taken. The claim must list every recipient the tx pays (see verifyAirdropTx).
// The first verified tx creates the airdrop row, in the same DB transaction (#135).
export const recordAirdropTxRoute = writeRoute<AirdropTxRecordResponse>('record-airdrop-tx', 30, async (db, req, res) => {
  const airdropId = airdropIdParam(req)
  const writer = requireWriteToken(req, airdropId) // before any DB read or chain call
  const owner = ownerOf(writer)
  const claim = parseTxClaim(jsonBody(req))

  const airdrop = await getAirdropRow(db, airdropId)
  // Legacy airdrops are summaries copied from Firestore: they take no txs (and spend no chain lookups).
  if (airdrop?.legacy) throw new HttpError(409, 'Legacy airdrops take no new transactions')
  if (airdrop && !ownedBy(airdrop, owner)) throw new HttpError(409, ID_TAKEN)

  const alreadyRecorded = async () => {
    const stored = await recordedTxAirdropId(db, claim.txHash)
    if (!stored) return false
    if (stored !== airdropId) throw new HttpError(409, 'Transaction is recorded under another airdrop')
    if (!sameRecipients(await recordedTxRecipients(db, claim.txHash), claim)) {
      throw new HttpError(409, 'Transaction is already recorded with other recipients')
    }
    return true
  }
  const answerRecorded = () => res.status(200).json({ status: 'recorded', txHash: claim.txHash, duplicate: true })

  if (await alreadyRecorded()) return answerRecorded()

  const wait = await chainBudgetWait(db, req, owner.creatorStakeKey)
  if (wait) throw new HttpError(429, 'Too many requests, retry shortly', wait)

  const tx = await lookUpTx(claim.txHash)
  if (!tx) {
    res.setHeader('Retry-After', String(TX_NOT_INDEXED_RETRY_AFTER_SECONDS))
    return res.status(202).json({ status: 'pending', txHash: claim.txHash, retryAfter: TX_NOT_INDEXED_RETRY_AFTER_SECONDS })
  }

  const verdict = verifyAirdropTx({
    tx,
    tokenId: owner.tokenId,
    creatorStakeKey: owner.creatorStakeKey,
    recipients: claim.recipients,
    // The service fee is ADA: only an ADA airdrop may pay the fee wallet more than its claim.
    unclaimedAllowed: owner.tokenId === 'lovelace' ? [WALLETS['STAKE_KEYS']['DEV']] : [],
  })
  if (!verdict.ok) throw new HttpError(422, verdict.reason)

  // The token's name, ticker, decimals and thumb come from the chain, once the tx is verified.
  let token = null
  if (!(await tokenExists(db, owner.tokenId))) {
    try {
      token = await chainCall(() => airdropTokenRow(owner.tokenId))
    } catch (error) {
      if (isChainNotFoundOrInvalid(error)) throw new HttpError(422, 'Unknown token')
      throw error
    }
  }

  let result
  try {
    result = await recordVerifiedTx(db, owner, claim, verdict.totalQty, token)
  } catch (error) {
    if (error instanceof AirdropOwnerMismatch) throw new HttpError(409, ID_TAKEN)
    throw error
  }
  if (result === 'duplicate') {
    // A concurrent request stored it first.
    if (await alreadyRecorded()) return answerRecorded()
    throw new HttpError(409, 'Transaction could not be recorded')
  }

  res.status(201).json({ status: 'recorded', txHash: claim.txHash, duplicate: false, recipientCount: claim.recipients.length, totalQty: verdict.totalQty })
})

// POST /api/airdrops/:id/complete, Authorization: Bearer <write token> → 200 { id, status: 'completed' }
// · 401 no valid write token · 409 before any verified tx (there is no row yet) or for a legacy airdrop.
// Txs posted afterwards are still recorded (a late batch must not be lost); the status stays 'completed'.
export const completeAirdropRoute = writeRoute<AirdropCompleteResponse>('complete-airdrop', 30, async (db, req, res) => {
  const id = airdropIdParam(req)
  const writer = requireWriteToken(req, id)
  if (await completeAirdrop(db, ownerOf(writer))) return res.status(200).json({ id, status: 'completed' })
  const airdrop = await getAirdropRow(db, id)
  if (airdrop?.legacy) throw new HttpError(409, 'Legacy airdrops are already completed')
  if (airdrop) throw new HttpError(409, ID_TAKEN)
  throw new HttpError(409, 'Airdrop has no verified transactions yet')
})
