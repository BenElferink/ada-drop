import 'server-only'
import type { NextApiRequest } from 'next'
import type { AirdropCompleteResponse, AirdropCreatedResponse, AirdropTxRecordResponse } from '@/@types'
import { blockfrostChainTxSource, type ChainTx } from '@/functions/backend/chainTx'
import { CHAIN_BUSY_MESSAGE, CHAIN_BUSY_RETRY_AFTER_SECONDS, isChainNotFoundOrInvalid, isChainRateLimited } from '@/functions/backend/chainError'
import { airdropTokenRow } from '@/functions/backend/airdropTokenRow'
import { verifyAirdropTx } from '@/functions/backend/verifyAirdropTx'
import { sleep } from '@/functions/sleep'
import { WALLETS } from '@/constants'
import { BadRequestError } from '../cursor'
import { HttpError, jsonBody, writeRoute } from '../writeApi'
import {
  completeAirdrop,
  createAirdrop,
  getAirdropRow,
  parseNewAirdrop,
  parseTxClaim,
  recordedTxAirdropId,
  recordedTxRecipients,
  recordVerifiedTx,
  sameRecipients,
  tokenExists,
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

// POST /api/airdrops { creatorStakeKey, tokenId, method } → 201 { id }: a pending airdrop, not listed
// until one of its txs is verified. The token's name, ticker, decimals and thumb come from the chain.
export const createAirdropRoute = writeRoute<AirdropCreatedResponse>('create-airdrop', 10, async (db, req, res) => {
  const input = parseNewAirdrop(jsonBody(req))

  let token = null
  if (!(await tokenExists(db, input.tokenId))) {
    try {
      token = await chainCall(() => airdropTokenRow(input.tokenId))
    } catch (error) {
      if (isChainNotFoundOrInvalid(error)) throw new BadRequestError('Unknown token')
      throw error
    }
  }

  const id = await createAirdrop(db, input, token)
  res.status(201).json({ id })
})

// POST /api/airdrops/:id/txs { txHash, recipients: [{ stakeKey, qty }] }
// → 201 recorded · 200 already recorded · 202 not on-chain yet (retry after Retry-After seconds)
// · 422 the tx doesn't match the claim (nothing stored) · 409 the tx is recorded under another airdrop
// or with other recipients, or the airdrop is legacy. The claim must list every recipient the tx pays (see verifyAirdropTx).
export const recordAirdropTxRoute = writeRoute<AirdropTxRecordResponse>('record-airdrop-tx', 30, async (db, req, res) => {
  const airdropId = airdropIdParam(req)
  const claim = parseTxClaim(jsonBody(req))

  const airdrop = await getAirdropRow(db, airdropId)
  if (!airdrop) throw new HttpError(404, 'Not found')
  // Legacy airdrops are summaries copied from Firestore: they take no txs (and spend no chain lookups).
  if (airdrop.legacy) throw new HttpError(409, 'Legacy airdrops take no new transactions')

  const alreadyRecorded = async () => {
    const owner = await recordedTxAirdropId(db, claim.txHash)
    if (!owner) return false
    if (owner !== airdropId) throw new HttpError(409, 'Transaction is recorded under another airdrop')
    if (!sameRecipients(await recordedTxRecipients(db, claim.txHash), claim)) {
      throw new HttpError(409, 'Transaction is already recorded with other recipients')
    }
    return true
  }
  const answerRecorded = () => res.status(200).json({ status: 'recorded', txHash: claim.txHash, duplicate: true })

  if (await alreadyRecorded()) return answerRecorded()

  const tx = await lookUpTx(claim.txHash)
  if (!tx) {
    res.setHeader('Retry-After', String(TX_NOT_INDEXED_RETRY_AFTER_SECONDS))
    return res.status(202).json({ status: 'pending', txHash: claim.txHash, retryAfter: TX_NOT_INDEXED_RETRY_AFTER_SECONDS })
  }

  const verdict = verifyAirdropTx({
    tx,
    tokenId: airdrop.tokenId,
    creatorStakeKey: airdrop.creatorStakeKey,
    recipients: claim.recipients,
    unclaimedAllowed: [WALLETS['STAKE_KEYS']['DEV']], // the service fee output
  })
  if (!verdict.ok) throw new HttpError(422, verdict.reason)

  const stored = await recordVerifiedTx(db, airdropId, claim, verdict.totalQty)
  if (!stored) {
    // A concurrent request stored it first.
    if (await alreadyRecorded()) return answerRecorded()
    throw new HttpError(409, 'Transaction could not be recorded')
  }

  res.status(201).json({ status: 'recorded', txHash: claim.txHash, duplicate: false, recipientCount: claim.recipients.length, totalQty: verdict.totalQty })
})

// POST /api/airdrops/:id/complete → 200 { id, status: 'completed' } · 409 before any verified tx.
// Txs posted afterwards are still recorded (a late batch must not be lost); the status stays 'completed'.
export const completeAirdropRoute = writeRoute<AirdropCompleteResponse>('complete-airdrop', 30, async (db, req, res) => {
  const id = airdropIdParam(req)
  if (await completeAirdrop(db, id)) return res.status(200).json({ id, status: 'completed' })
  const airdrop = await getAirdropRow(db, id)
  if (!airdrop) throw new HttpError(404, 'Not found')
  if (airdrop.legacy) throw new HttpError(409, 'Legacy airdrops are already completed')
  throw new HttpError(409, 'Airdrop has no verified transactions yet')
})
