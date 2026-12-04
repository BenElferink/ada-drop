// Writes a MigrationPlan into Postgres idempotently. Run it inside a transaction (see runMigration).
// Rows are upserted on their natural keys and only rewritten when a value differs, so a second
// run over the same source reports zero inserts, updates and deletes.
import { inArray, sql, type SQL } from 'drizzle-orm'
import { airdropRecipients, airdrops, airdropTxs, tokens } from '../schema'
import type { Db } from '../types'
import type { MigrationPlan } from './transform'

export interface TableCounts {
  inserted: number
  updated: number
  deleted: number
}

export interface LoadCounts {
  tokens: TableCounts
  airdrops: TableCounts
  txs: TableCounts
  recipients: TableCounts
}

const BATCH = 2000

const chunks = <T>(xs: T[], size = BATCH): T[][] => {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size))
  return out
}

const tally = (rows: { inserted: boolean }[], counts: TableCounts) => {
  for (const r of rows) {
    if (r.inserted) counts.inserted++
    else counts.updated++
  }
}

const empty = (): TableCounts => ({ inserted: 0, updated: 0, deleted: 0 })

// `xmax = 0` holds for a row this statement inserted, not for one it updated.
const insertedFlag = { inserted: sql<boolean>`(xmax = 0)` }

/** `(a, b) IS DISTINCT FROM (excluded.a, excluded.b)` for the given columns. */
const changed = (table: string, columns: string[]): SQL =>
  sql.raw(`(${columns.map((c) => `"${table}"."${c}"`).join(', ')}) IS DISTINCT FROM (${columns.map((c) => `excluded."${c}"`).join(', ')})`)

export class TxOwnershipConflict extends Error {}

export const load = async (db: Db, plan: MigrationPlan): Promise<LoadCounts> => {
  const counts: LoadCounts = { tokens: empty(), airdrops: empty(), txs: empty(), recipients: empty() }
  const airdropIds = plan.airdrops.map((a) => a.id)

  // 1. Prune children of migrated airdrops that the source no longer has (e.g. a tx now kept in another airdrop).
  const plannedRecipients = new Set(plan.recipients.map((r) => `${r.txHash}|${r.stakeKey}|${r.airdropId}`))
  const plannedTxs = new Set(plan.txs.map((t) => `${t.txHash}|${t.airdropId}`))
  for (const ids of chunks(airdropIds, 500)) {
    const existingRecipients = await db
      .select({ txHash: airdropRecipients.txHash, stakeKey: airdropRecipients.stakeKey, airdropId: airdropRecipients.airdropId })
      .from(airdropRecipients)
      .where(inArray(airdropRecipients.airdropId, ids))
    const staleRecipients = existingRecipients.filter((r) => !plannedRecipients.has(`${r.txHash}|${r.stakeKey}|${r.airdropId}`))
    for (const batch of chunks(staleRecipients)) {
      const keys = sql.join(batch.map((r) => sql`(${r.txHash}, ${r.stakeKey})`), sql`, `)
      const deleted = await db
        .delete(airdropRecipients)
        .where(sql`(${airdropRecipients.txHash}, ${airdropRecipients.stakeKey}) IN (${keys})`)
        .returning({ txHash: airdropRecipients.txHash })
      counts.recipients.deleted += deleted.length
    }

    const existingTxs = await db
      .select({ txHash: airdropTxs.txHash, airdropId: airdropTxs.airdropId })
      .from(airdropTxs)
      .where(inArray(airdropTxs.airdropId, ids))
    const staleTxs = existingTxs.filter((t) => !plannedTxs.has(`${t.txHash}|${t.airdropId}`))
    for (const batch of chunks(staleTxs)) {
      const deleted = await db
        .delete(airdropTxs)
        .where(inArray(airdropTxs.txHash, batch.map((t) => t.txHash)))
        .returning({ txHash: airdropTxs.txHash })
      counts.txs.deleted += deleted.length
    }
  }

  // 2. A tx hash stored under an airdrop other than the one the plan puts it in is never moved: stop.
  //    (Its owner is outside this plan: written by the app, or an airdrop this run now skips.)
  const owner = new Map(plan.txs.map((t) => [t.txHash, t.airdropId]))
  for (const hashes of chunks([...owner.keys()], 1000)) {
    const existing = await db
      .select({ txHash: airdropTxs.txHash, airdropId: airdropTxs.airdropId })
      .from(airdropTxs)
      .where(inArray(airdropTxs.txHash, hashes))
    const conflicts = existing.filter((t) => t.airdropId !== owner.get(t.txHash))
    if (conflicts.length)
      throw new TxOwnershipConflict(
        `tx already stored under another airdrop: ${conflicts.map((c) => `${c.txHash} in ${c.airdropId} (source: ${owner.get(c.txHash)})`).join('; ')}`,
      )
  }

  // 3. Upserts, parents first. Each only rewrites rows whose values differ.
  for (const batch of chunks(plan.tokens)) {
    const rows = await db
      .insert(tokens)
      .values(batch)
      .onConflictDoUpdate({
        target: tokens.tokenId,
        set: {
          name: sql`excluded.name`,
          ticker: sql`excluded.ticker`,
          decimals: sql`excluded.decimals`,
          thumb: sql`excluded.thumb`,
          updatedAt: sql`excluded.updated_at`,
        },
        // Latest wins: never overwrite metadata stored by something newer than the source.
        setWhere: sql`excluded.updated_at >= ${tokens.updatedAt} AND ${changed('tokens', ['name', 'ticker', 'decimals', 'thumb', 'updated_at'])}`,
      })
      .returning(insertedFlag)
    tally(rows, counts.tokens)
  }

  for (const batch of chunks(plan.airdrops)) {
    const rows = await db
      .insert(airdrops)
      .values(batch)
      .onConflictDoUpdate({
        target: airdrops.id,
        set: {
          createdAt: sql`excluded.created_at`,
          creatorStakeKey: sql`excluded.creator_stake_key`,
          tokenId: sql`excluded.token_id`,
          method: sql`excluded.method`,
          totalQty: sql`excluded.total_qty`,
          recipientCount: sql`excluded.recipient_count`,
          txCount: sql`excluded.tx_count`,
          status: sql`excluded.status`,
          legacy: sql`excluded.legacy`,
        },
        setWhere: changed('airdrops', ['created_at', 'creator_stake_key', 'token_id', 'method', 'total_qty', 'recipient_count', 'tx_count', 'status', 'legacy']),
      })
      .returning(insertedFlag)
    tally(rows, counts.airdrops)
  }

  for (const batch of chunks(plan.txs)) {
    const rows = await db
      .insert(airdropTxs)
      .values(batch)
      .onConflictDoUpdate({
        target: airdropTxs.txHash,
        set: {
          createdAt: sql`excluded.created_at`,
          recipientCount: sql`excluded.recipient_count`,
          totalQty: sql`excluded.total_qty`,
        },
        setWhere: sql`${airdropTxs.airdropId} = excluded.airdrop_id AND ${changed('airdrop_txs', ['created_at', 'recipient_count', 'total_qty'])}`,
      })
      .returning(insertedFlag)
    tally(rows, counts.txs)
  }

  for (const batch of chunks(plan.recipients)) {
    const rows = await db
      .insert(airdropRecipients)
      .values(batch)
      .onConflictDoUpdate({
        target: [airdropRecipients.txHash, airdropRecipients.stakeKey],
        set: { qty: sql`excluded.qty` },
        setWhere: changed('airdrop_recipients', ['qty']),
      })
      .returning(insertedFlag)
    tally(rows, counts.recipients)
  }

  return counts
}

export const totalChanges = (c: LoadCounts) =>
  Object.values(c).reduce((n, t: TableCounts) => n + t.inserted + t.updated + t.deleted, 0)
