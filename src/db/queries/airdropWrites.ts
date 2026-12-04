import 'server-only'
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { bech32 } from 'bech32'
import { BadRequestError } from '../cursor'
import { AIRDROP_METHODS, airdropRecipients, airdrops, airdropTxs, tokens, type AirdropMethod, type AirdropRow, type NewToken } from '../schema'
import type { Db } from '../types'

/** Most recipients one recorded tx may claim (the payout builds at most 200 outputs per tx). */
export const MAX_TX_RECIPIENTS = 250

const TOKEN_ID_RE = /^[0-9a-f]{56}(?:[0-9a-f]{2}){0,32}$/ // policy id + hex asset name (0-32 bytes)
const TX_HASH_RE = /^[0-9a-f]{64}$/
const QTY_RE = /^[1-9]\d{0,39}$/ // positive whole number in base units

/** A CIP-19 reward (stake) address: 'stake1…' on mainnet, 'stake_test1…' on test networks. */
export const isStakeKey = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length > 120) return false
  try {
    const { prefix, words } = bech32.decode(value, 120)
    const bytes = bech32.fromWords(words)
    const type = bytes[0] >> 4
    return (prefix === 'stake' || prefix === 'stake_test') && bytes.length === 29 && (type === 0b1110 || type === 0b1111)
  } catch {
    return false
  }
}

export const isTokenId = (value: unknown): value is string => value === 'lovelace' || (typeof value === 'string' && TOKEN_ID_RE.test(value))

export interface NewAirdropInput {
  creatorStakeKey: string
  tokenId: string
  method: AirdropMethod | null
}

export const parseNewAirdrop = (body: Record<string, unknown>): NewAirdropInput => {
  const { creatorStakeKey, tokenId, method } = body
  if (!isStakeKey(creatorStakeKey)) throw new BadRequestError('creatorStakeKey must be a stake address')
  if (!isTokenId(tokenId)) throw new BadRequestError("tokenId must be 'lovelace' or a policy id + hex asset name")
  if (method != null && !AIRDROP_METHODS.includes(method as AirdropMethod)) {
    throw new BadRequestError(`method must be one of ${AIRDROP_METHODS.join(', ')}`)
  }
  // bech32 may be all upper case; addresses decode to lower case, so store that.
  return { creatorStakeKey: creatorStakeKey.toLowerCase(), tokenId, method: (method as AirdropMethod | undefined) ?? null }
}

export interface TxClaimInput {
  txHash: string
  recipients: { stakeKey: string; qty: string }[]
}

const parseQty = (value: unknown): string | null => {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && QTY_RE.test(value)) return value
  return null
}

export const parseTxClaim = (body: Record<string, unknown>): TxClaimInput => {
  const txHash = typeof body.txHash === 'string' ? body.txHash.toLowerCase() : ''
  if (!TX_HASH_RE.test(txHash)) throw new BadRequestError('txHash must be 64 hex characters')

  const list = body.recipients
  if (!Array.isArray(list) || !list.length) throw new BadRequestError('recipients must be a non-empty array')
  if (list.length > MAX_TX_RECIPIENTS) throw new BadRequestError(`At most ${MAX_TX_RECIPIENTS} recipients per transaction`)

  const seen = new Set<string>()
  const recipients = list.map((item, i) => {
    const { stakeKey: raw, qty } = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    if (!isStakeKey(raw)) throw new BadRequestError(`recipients[${i}].stakeKey must be a stake address`)
    const stakeKey = raw.toLowerCase()
    if (seen.has(stakeKey)) throw new BadRequestError(`recipients[${i}].stakeKey is listed twice`)
    seen.add(stakeKey)
    const parsed = parseQty(qty)
    if (!parsed) throw new BadRequestError(`recipients[${i}].qty must be a positive whole number`)
    return { stakeKey, qty: parsed }
  })

  return { txHash, recipients }
}

// 20 URL-safe characters, like the Firestore ids migrated by #53.
const newAirdropId = () => randomBytes(15).toString('base64url')

export const tokenExists = async (db: Db, tokenId: string): Promise<boolean> =>
  (await db.select({ tokenId: tokens.tokenId }).from(tokens).where(eq(tokens.tokenId, tokenId)).limit(1)).length > 0

/** Creates a 'pending' airdrop (not listed until a tx is verified). The token row must exist or be given. */
export const createAirdrop = async (db: Db, input: NewAirdropInput, token: NewToken | null): Promise<string> => {
  const id = newAirdropId()
  await db.transaction(async (tx) => {
    if (token) await tx.insert(tokens).values(token).onConflictDoNothing()
    await tx.insert(airdrops).values({ id, ...input })
  })
  return id
}

export const getAirdropRow = async (db: Db, id: string): Promise<AirdropRow | null> =>
  (await db.select().from(airdrops).where(eq(airdrops.id, id)).limit(1))[0] ?? null

/** The airdrop a tx is already recorded under, or null. */
export const recordedTxAirdropId = async (db: Db, txHash: string): Promise<string | null> =>
  (await db.select({ airdropId: airdropTxs.airdropId }).from(airdropTxs).where(eq(airdropTxs.txHash, txHash)).limit(1))[0]?.airdropId ?? null

/** The recipients stored for a tx, as stake key → qty. */
export const recordedTxRecipients = async (db: Db, txHash: string): Promise<Map<string, string>> =>
  new Map(
    (await db.select({ stakeKey: airdropRecipients.stakeKey, qty: airdropRecipients.qty }).from(airdropRecipients).where(eq(airdropRecipients.txHash, txHash))).map(
      (r) => [r.stakeKey, r.qty],
    ),
  )

/** True when the claim lists exactly the stored recipients and quantities. */
export const sameRecipients = (stored: Map<string, string>, claim: TxClaimInput): boolean =>
  stored.size === claim.recipients.length && claim.recipients.every(({ stakeKey, qty }) => stored.get(stakeKey) === qty)

/**
 * Stores a verified tx, its recipients and the airdrop's new totals in one DB transaction.
 * Returns false (and changes nothing) when the tx was already stored, e.g. by a concurrent request.
 */
export const recordVerifiedTx = async (db: Db, airdropId: string, claim: TxClaimInput, totalQty: string): Promise<boolean> =>
  db.transaction(async (tx) => {
    const inserted = await tx
      .insert(airdropTxs)
      .values({ txHash: claim.txHash, airdropId, recipientCount: claim.recipients.length, totalQty })
      .onConflictDoNothing()
      .returning({ txHash: airdropTxs.txHash })
    if (!inserted.length) return false

    await tx.insert(airdropRecipients).values(claim.recipients.map(({ stakeKey, qty }) => ({ txHash: claim.txHash, stakeKey, airdropId, qty })))

    await tx
      .update(airdrops)
      .set({
        totalQty: sql`${airdrops.totalQty} + ${totalQty}::numeric`,
        recipientCount: sql`${airdrops.recipientCount} + ${claim.recipients.length}`,
        txCount: sql`${airdrops.txCount} + 1`,
        status: sql`CASE WHEN ${airdrops.status} = 'pending' THEN 'active' ELSE ${airdrops.status} END`,
      })
      .where(eq(airdrops.id, airdropId))

    return true
  })

/** Marks an airdrop with at least one verified tx as completed. False when it has none yet. */
export const completeAirdrop = async (db: Db, id: string): Promise<boolean> => {
  const updated = await db
    .update(airdrops)
    .set({ status: 'completed' })
    .where(sql`${airdrops.id} = ${id} AND ${airdrops.txCount} > 0`)
    .returning({ id: airdrops.id })
  return updated.length > 0
}
