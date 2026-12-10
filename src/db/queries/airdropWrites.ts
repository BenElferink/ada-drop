import 'server-only'
import { eq, sql } from 'drizzle-orm'
import { bech32 } from 'bech32'
import { BadRequestError } from '../cursor'
import { AIRDROP_METHODS, airdropRecipients, airdrops, airdropTxs, tokens, writeRateLimits, type AirdropMethod, type AirdropRow, type NewToken } from '../schema'
import type { Db } from '../types'

/** Most recipients one recorded tx may claim (the payout builds at most 200 outputs per tx). */
export const MAX_TX_RECIPIENTS = 250

const TOKEN_ID_RE = /^[0-9a-f]{56}(?:[0-9a-f]{2}){0,32}$/ // policy id + hex asset name (0-32 bytes)
const TX_HASH_RE = /^[0-9a-f]{64}$/
const QTY_RE = /^[1-9]\d{0,39}$/ // positive whole number in base units

/**
 * A CIP-19 mainnet reward (stake) address, 'stake1…'. Testnet keys ('stake_test1…') are refused:
 * the write API records mainnet airdrops only, since Previews share the production database (#135).
 */
export const isMainnetStakeKey = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length > 120) return false
  try {
    const { prefix, words } = bech32.decode(value, 120)
    const bytes = bech32.fromWords(words)
    const type = bytes[0] >> 4
    return prefix === 'stake' && (bytes[0] & 0x0f) === 1 && bytes.length === 29 && (type === 0b1110 || type === 0b1111)
  } catch {
    return false
  }
}

export const isTokenId = (value: unknown): value is string => value === 'lovelace' || (typeof value === 'string' && TOKEN_ID_RE.test(value))

export interface TxClaimInput {
  txHash: string
  recipients: { stakeKey: string; qty: string }[]
}

const parseQty = (value: unknown): string | null => {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && QTY_RE.test(value)) return value
  return null
}

const AIRDROP_ID_RE = /^[A-Za-z0-9_-]{20}$/

/** The airdrop a write is for: its id (from the URL) and its token and method (from the body). */
export const parseAirdropScope = (airdropId: string, body: Record<string, unknown>): Omit<AirdropOwner, 'creatorStakeKey'> => {
  if (!AIRDROP_ID_RE.test(airdropId)) throw new BadRequestError('The airdrop id must be 20 URL-safe characters')
  if (!isTokenId(body.tokenId)) throw new BadRequestError('tokenId must be lovelace or a policy id and asset name in hex')
  const method = body.method ?? null
  if (method !== null && !AIRDROP_METHODS.includes(method as AirdropMethod)) throw new BadRequestError(`method must be one of ${AIRDROP_METHODS.join(', ')}, or null`)
  return { id: airdropId, tokenId: body.tokenId, method: method as AirdropMethod | null }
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
    if (!isMainnetStakeKey(raw)) throw new BadRequestError(`recipients[${i}].stakeKey must be a mainnet stake address`)
    const stakeKey = raw.toLowerCase()
    if (seen.has(stakeKey)) throw new BadRequestError(`recipients[${i}].stakeKey is listed twice`)
    seen.add(stakeKey)
    const parsed = parseQty(qty)
    if (!parsed) throw new BadRequestError(`recipients[${i}].qty must be a positive whole number`)
    return { stakeKey, qty: parsed }
  })

  return { txHash, recipients }
}

export const tokenExists = async (db: Db, tokenId: string): Promise<boolean> =>
  (await db.select({ tokenId: tokens.tokenId }).from(tokens).where(eq(tokens.tokenId, tokenId)).limit(1)).length > 0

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

/** Who an airdrop belongs to and what it pays, as its write token claims (#135). */
export interface AirdropOwner {
  id: string
  creatorStakeKey: string
  tokenId: string
  method: AirdropMethod | null
}

/** True when a stored airdrop is the one a write is for: the token's creator, and the same token and method. */
export const ownedBy = (row: Pick<AirdropRow, 'creatorStakeKey' | 'tokenId' | 'method' | 'legacy'>, owner: AirdropOwner): boolean =>
  !row.legacy && row.creatorStakeKey === owner.creatorStakeKey && row.tokenId === owner.tokenId && (row.method ?? null) === owner.method

/** The stored airdrop belongs to someone else, or isn't the one the token describes. */
export class AirdropOwnerMismatch extends Error {}

class RolledBack extends Error {}

export type RecordResult = 'recorded' | 'duplicate'

/**
 * Stores a verified tx, its recipients and the airdrop's totals in one DB transaction. The airdrop
 * row is created here, with its first tx, so no row exists without a tx verified on mainnet (#135).
 * `token` is the token row to add if missing. Returns 'duplicate' (and changes nothing) when the tx
 * was already stored, e.g. by a concurrent request. Throws AirdropOwnerMismatch when the airdrop id
 * is taken by a row the token doesn't describe.
 */
export const recordVerifiedTx = async (
  db: Db,
  owner: AirdropOwner,
  claim: TxClaimInput,
  totalQty: string,
  token: NewToken | null,
): Promise<RecordResult> => {
  try {
    return await db.transaction(async (tx) => {
      if (token) await tx.insert(tokens).values(token).onConflictDoNothing()

      const created = await tx
        .insert(airdrops)
        .values({
          id: owner.id,
          creatorStakeKey: owner.creatorStakeKey,
          tokenId: owner.tokenId,
          method: owner.method,
          totalQty,
          recipientCount: claim.recipients.length,
          txCount: 1,
          status: 'active',
        })
        .onConflictDoNothing()
        .returning({ id: airdrops.id })

      if (!created.length) {
        const [row] = await tx.select().from(airdrops).where(eq(airdrops.id, owner.id)).for('update')
        if (!row || !ownedBy(row, owner)) throw new AirdropOwnerMismatch()
      }

      const inserted = await tx
        .insert(airdropTxs)
        .values({ txHash: claim.txHash, airdropId: owner.id, recipientCount: claim.recipients.length, totalQty })
        .onConflictDoNothing()
        .returning({ txHash: airdropTxs.txHash })
      // Stored meanwhile: undo the row created above, if any, so it can't exist without its own tx.
      if (!inserted.length) throw new RolledBack()

      await tx.insert(airdropRecipients).values(claim.recipients.map(({ stakeKey, qty }) => ({ txHash: claim.txHash, stakeKey, airdropId: owner.id, qty })))

      if (!created.length) {
        await tx
          .update(airdrops)
          .set({
            totalQty: sql`${airdrops.totalQty} + ${totalQty}::numeric`,
            recipientCount: sql`${airdrops.recipientCount} + ${claim.recipients.length}`,
            txCount: sql`${airdrops.txCount} + 1`,
            // A 'pending' row made by the code before #135 becomes active with its first tx (only until
            // migration 0003 removes pending rows; a no-op afterwards).
            status: sql`CASE WHEN ${airdrops.status} = 'pending' THEN 'active' ELSE ${airdrops.status} END`,
          })
          .where(eq(airdrops.id, owner.id))
      }

      return 'recorded' as const
    })
  } catch (error) {
    if (error instanceof RolledBack) return 'duplicate'
    throw error
  }
}

/**
 * Marks the creator's airdrop completed. False when there is no such row (it gets one with its first
 * tx), or only a 'pending' one made by the code before #135, which has no tx to complete.
 */
export const completeAirdrop = async (db: Db, owner: Pick<AirdropOwner, 'id' | 'creatorStakeKey'>): Promise<boolean> => {
  const updated = await db
    .update(airdrops)
    .set({ status: 'completed' })
    .where(
      sql`${airdrops.id} = ${owner.id} AND ${airdrops.creatorStakeKey} = ${owner.creatorStakeKey} AND NOT ${airdrops.legacy} AND ${airdrops.txCount} > 0`,
    )
    .returning({ id: airdrops.id })
  return updated.length > 0
}

/**
 * Counts `units` calls in a one-minute window kept in the database, so it holds across every server
 * instance (#135), and returns the seconds to wait when `bucket` is over `limitPerMinute`, else 0.
 * With `sweepIdle`, a new window also drops buckets idle for an hour, so per-IP and per-key buckets
 * don't pile up (at most once a minute when only the shared bucket sweeps).
 */
export const dbRateLimitWait = async (
  db: Db,
  bucket: string,
  limitPerMinute: number,
  { units = 1, sweepIdle = false }: { units?: number; sweepIdle?: boolean } = {},
): Promise<number> => {
  const result = await db.execute<{ count: number; wait: number | string }>(sql`
    INSERT INTO ${writeRateLimits} (bucket, window_start, count) VALUES (${bucket}, now(), ${units})
    ON CONFLICT (bucket) DO UPDATE SET
      count = CASE WHEN ${writeRateLimits}.window_start <= now() - interval '1 minute' THEN ${units} ELSE ${writeRateLimits}.count + ${units} END,
      window_start = CASE WHEN ${writeRateLimits}.window_start <= now() - interval '1 minute' THEN now() ELSE ${writeRateLimits}.window_start END
    RETURNING count, ceil(extract(epoch FROM (window_start + interval '1 minute' - now())))::int AS wait`)
  const rows = (Array.isArray(result) ? result : (result as { rows: { count: number; wait: number | string }[] }).rows) ?? []
  const row = rows[0]
  if (sweepIdle && row && Number(row.count) === units) await db.delete(writeRateLimits).where(sql`${writeRateLimits.windowStart} < now() - interval '1 hour'`)
  return row && Number(row.count) > limitPerMinute ? Math.max(1, Number(row.wait)) : 0
}
