import 'server-only'
import { and, asc, desc, eq, gt, ilike, or, sql, type SQL } from 'drizzle-orm'
import type {
  AirdropDetailResponse,
  AirdropListItem,
  AirdropListResponse,
  AirdropMonthsResponse,
  AirdropRecipientsResponse,
} from '@/@types'
import { BadRequestError, decodeCursor, encodeCursor } from '../cursor'
import { airdropRecipients, airdrops, airdropTxs, tokens } from '../schema'
import type { Db } from '../types'

// Airdrops are public only once at least one of their transactions has been verified on-chain,
// or when they are legacy summaries copied from Firestore (which recorded no transactions for them).
const isListed = or(gt(airdrops.txCount, 0), eq(airdrops.legacy, true))!

const listColumns = {
  id: airdrops.id,
  createdAt: airdrops.createdAt,
  creatorStakeKey: airdrops.creatorStakeKey,
  method: airdrops.method,
  totalQty: airdrops.totalQty,
  recipientCount: airdrops.recipientCount,
  txCount: airdrops.txCount,
  legacy: airdrops.legacy,
  tokenId: tokens.tokenId,
  tokenName: tokens.name,
  tokenTicker: tokens.ticker,
  tokenDecimals: tokens.decimals,
  tokenThumb: tokens.thumb,
}

type ListRow = {
  id: string
  createdAt: Date
  creatorStakeKey: string
  method: AirdropListItem['method']
  totalQty: string
  recipientCount: number
  txCount: number
  legacy: boolean
  tokenId: string
  tokenName: string
  tokenTicker: string
  tokenDecimals: number
  tokenThumb: string
}

const toListItem = (r: ListRow): AirdropListItem => ({
  id: r.id,
  createdAt: r.createdAt.toISOString(),
  creatorStakeKey: r.creatorStakeKey,
  token: { id: r.tokenId, name: r.tokenName, ticker: r.tokenTicker, decimals: r.tokenDecimals, thumb: r.tokenThumb },
  method: r.method,
  totalQty: r.totalQty,
  recipientCount: r.recipientCount,
  txCount: r.txCount,
  legacy: r.legacy,
})

const MONTH_RE = /^(2\d{3})-(0[1-9]|1[0-2])$/ // 2000-01 .. 2999-12
const ISO_MS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/ // Date#toISOString, as cursors carry it

/** 'YYYY-MM' → [start, end) in UTC. */
export const monthRange = (month: string): [Date, Date] => {
  const m = MONTH_RE.exec(month)
  if (!m) throw new BadRequestError('month must be YYYY-MM')
  const year = Number(m[1])
  const index = Number(m[2]) - 1
  return [new Date(Date.UTC(year, index, 1)), new Date(Date.UTC(year, index + 1, 1))]
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

export interface ListAirdropsParams {
  limit: number
  cursor?: string
  month?: string
  q?: string
}

/** Listed airdrops, newest first, keyset-paged on (created_at, id). */
export const listAirdrops = async (db: Db, { limit, cursor, month, q }: ListAirdropsParams): Promise<AirdropListResponse> => {
  const where: (SQL | undefined)[] = [isListed]

  if (month) {
    const [start, end] = monthRange(month)
    where.push(sql`${airdrops.createdAt} >= ${start.toISOString()}::timestamptz AND ${airdrops.createdAt} < ${end.toISOString()}::timestamptz`)
  }

  const term = q?.trim()
  if (term) {
    const escaped = escapeLike(term)
    where.push(
      or(
        ilike(tokens.name, `%${escaped}%`),
        ilike(tokens.ticker, `%${escaped}%`),
        ilike(airdrops.tokenId, `${escaped}%`), // token id or its policy id
        eq(airdrops.creatorStakeKey, term),
      ),
    )
  }

  if (cursor) {
    const [createdAt, id] = decodeCursor(cursor, 2)
    if (!ISO_MS_RE.test(createdAt) || Number.isNaN(Date.parse(createdAt))) throw new BadRequestError('Invalid cursor')
    where.push(sql`(${airdrops.createdAt}, ${airdrops.id}) < (${createdAt}::timestamptz, ${id})`)
  }

  const rows = await db
    .select(listColumns)
    .from(airdrops)
    .innerJoin(tokens, eq(tokens.tokenId, airdrops.tokenId))
    .where(and(...where))
    .orderBy(desc(airdrops.createdAt), desc(airdrops.id))
    .limit(limit + 1)

  const page = rows.slice(0, limit)
  const last = page[page.length - 1]

  return {
    items: page.map(toListItem),
    nextCursor: rows.length > limit && last ? encodeCursor([last.createdAt.toISOString(), last.id]) : null,
  }
}

/** Count of listed airdrops per UTC month, newest first. */
export const listAirdropMonths = async (db: Db): Promise<AirdropMonthsResponse> => {
  const month = sql<string>`to_char(${airdrops.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM')`

  const rows = await db
    .select({ month, count: sql<number>`count(*)::int` })
    .from(airdrops)
    .where(isListed)
    .groupBy(month)
    .orderBy(desc(month))

  return rows.map((r) => ({ month: r.month, count: Number(r.count) }))
}

const getListedAirdrop = async (db: Db, id: string): Promise<AirdropListItem | null> => {
  const [row] = await db
    .select(listColumns)
    .from(airdrops)
    .innerJoin(tokens, eq(tokens.tokenId, airdrops.tokenId))
    .where(and(eq(airdrops.id, id), isListed))
    .limit(1)

  return row ? toListItem(row) : null
}

/**
 * One listed airdrop and its verified transactions, biggest payout first (the order batches are signed in),
 * ties by tx hash; or null.
 */
export const getAirdrop = async (db: Db, id: string): Promise<AirdropDetailResponse | null> => {
  const airdrop = await getListedAirdrop(db, id)
  if (!airdrop) return null

  const txs = await db
    .select({
      txHash: airdropTxs.txHash,
      createdAt: airdropTxs.createdAt,
      recipientCount: airdropTxs.recipientCount,
      totalQty: airdropTxs.totalQty,
    })
    .from(airdropTxs)
    .where(eq(airdropTxs.airdropId, id))
    .orderBy(desc(airdropTxs.totalQty), asc(airdropTxs.txHash))

  return { ...airdrop, txs: txs.map((t) => ({ ...t, createdAt: t.createdAt.toISOString() })) }
}

export interface ListRecipientsParams {
  limit: number
  cursor?: string
  tx?: string
}

const WHOLE_RE = /^\d+(\.0+)?$/ // a whole qty as numeric::text gives it ('10', or '10.0' if stored with a scale)

/**
 * Recipients of a listed airdrop (optionally one tx), biggest amount first, ties by (tx_hash, stake_key);
 * keyset-paged on (qty desc, tx_hash, stake_key). Null if the airdrop isn't listed.
 */
export const listAirdropRecipients = async (
  db: Db,
  airdropId: string,
  { limit, cursor, tx }: ListRecipientsParams,
): Promise<AirdropRecipientsResponse | null> => {
  const [listed] = await db
    .select({ id: airdrops.id })
    .from(airdrops)
    .where(and(eq(airdrops.id, airdropId), isListed))
    .limit(1)
  if (!listed) return null

  const where: SQL[] = [eq(airdropRecipients.airdropId, airdropId)]
  if (tx) where.push(eq(airdropRecipients.txHash, tx))
  if (cursor) {
    const [qty, txHash, stakeKey] = decodeCursor(cursor, 3)
    if (!WHOLE_RE.test(qty)) throw new BadRequestError('Invalid cursor')
    // After (qty, txHash, stakeKey) in (qty desc, tx_hash asc, stake_key asc) order.
    where.push(
      sql`(${airdropRecipients.qty} < ${qty}::numeric OR (${airdropRecipients.qty} = ${qty}::numeric AND (${airdropRecipients.txHash}, ${airdropRecipients.stakeKey}) > (${txHash}, ${stakeKey})))`,
    )
  }

  const rows = await db
    .select({ stakeKey: airdropRecipients.stakeKey, txHash: airdropRecipients.txHash, qty: airdropRecipients.qty })
    .from(airdropRecipients)
    .where(and(...where))
    .orderBy(desc(airdropRecipients.qty), asc(airdropRecipients.txHash), asc(airdropRecipients.stakeKey))
    .limit(limit + 1)

  const page = rows.slice(0, limit)
  const last = page[page.length - 1]

  return {
    items: page,
    nextCursor: rows.length > limit && last ? encodeCursor([last.qty, last.txHash, last.stakeKey]) : null,
  }
}
