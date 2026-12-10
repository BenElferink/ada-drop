import { sql } from 'drizzle-orm'
import { boolean, check, foreignKey, index, integer, numeric, pgTable, primaryKey, text, timestamp, unique } from 'drizzle-orm/pg-core'

// Timestamps keep millisecond precision so a row's created_at survives a round trip through
// a JS Date (and so through a paging cursor) unchanged.
const ts = (name: string) => timestamp(name, { withTimezone: true, precision: 3, mode: 'date' })

// Quantities are on-chain base units (lovelace, or a token's smallest unit): whole numbers that
// can exceed 2^53, so they are `numeric` and travel as strings.
const qty = (name: string) => numeric(name)

// numeric also admits 'NaN' and 'Infinity' (NaN >= 0 and trunc(NaN) = NaN are true in Postgres), so rule them out.
const wholeNonNegative = (column: string) =>
  sql.raw(`${column} >= 0 AND ${column} < 'Infinity' AND ${column} <> 'NaN' AND ${column} = trunc(${column})`)

export const AIRDROP_METHODS = ['holders', 'delegators', 'custom'] as const
export type AirdropMethod = (typeof AIRDROP_METHODS)[number]

// pending: no verified tx yet (never listed) · active: paying out · completed: done.
// Since #135 the app never creates 'pending' rows: a row is created together with its first tx verified on
// mainnet, so stub or test data can't reach the shared database. The status and its CHECK stay until the
// older code is gone (a later migration removes them).
export const AIRDROP_STATUSES = ['pending', 'active', 'completed'] as const
export type AirdropStatus = (typeof AIRDROP_STATUSES)[number]

const inList = (column: string, values: readonly string[]) =>
  sql.raw(`${column} IN (${values.map((v) => `'${v}'`).join(', ')})`)

export const tokens = pgTable(
  'tokens',
  {
    tokenId: text('token_id').primaryKey(), // 'lovelace' or policy id + hex asset name
    name: text('name').notNull(),
    ticker: text('ticker').notNull().default(''),
    decimals: integer('decimals').notNull().default(0),
    thumb: text('thumb').notNull().default(''),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [check('tokens_decimals_check', sql`${t.decimals} BETWEEN 0 AND 255`)],
)

export const airdrops = pgTable(
  'airdrops',
  {
    id: text('id').primaryKey(),
    createdAt: ts('created_at').notNull().defaultNow(),
    creatorStakeKey: text('creator_stake_key').notNull(),
    tokenId: text('token_id')
      .notNull()
      .references(() => tokens.tokenId, { onUpdate: 'cascade' }),
    method: text('method').$type<AirdropMethod>(), // null: unknown (airdrops recorded before methods were stored)
    totalQty: qty('total_qty').notNull().default('0'),
    recipientCount: integer('recipient_count').notNull().default(0),
    txCount: integer('tx_count').notNull().default(0),
    status: text('status').$type<AirdropStatus>().notNull().default('pending'),
    // A summary-only airdrop copied from Firestore, which recorded no txs or recipients for it
    // (2022-12 → 2025-02). Its total is the recorded one; wallet and tx counts were not recorded.
    legacy: boolean('legacy').notNull().default(false),
  },
  (t) => [
    index('airdrops_created_at_idx').on(t.createdAt.desc(), t.id.desc()),
    index('airdrops_creator_stake_key_idx').on(t.creatorStakeKey),
    index('airdrops_token_id_idx').on(t.tokenId),
    check('airdrops_method_check', inList('method', AIRDROP_METHODS)),
    check('airdrops_status_check', inList('status', AIRDROP_STATUSES)),
    check('airdrops_total_qty_check', wholeNonNegative('total_qty')),
    check('airdrops_counts_check', sql`${t.recipientCount} >= 0 AND ${t.txCount} >= 0`),
    // Listing goes by tx_count > 0 (or legacy): an airdrop is 'pending' exactly while it has no verified tx.
    check('airdrops_status_tx_count_check', sql`(${t.status} = 'pending') = (${t.txCount} = 0 AND NOT ${t.legacy})`),
    // A legacy airdrop is done and has no tx or recipient rows: the app can't record txs under it.
    check('airdrops_legacy_check', sql`NOT ${t.legacy} OR (${t.txCount} = 0 AND ${t.recipientCount} = 0 AND ${t.status} = 'completed')`),
  ],
)

// Only transactions the server has verified on-chain are stored.
export const airdropTxs = pgTable(
  'airdrop_txs',
  {
    txHash: text('tx_hash').primaryKey(),
    airdropId: text('airdrop_id')
      .notNull()
      .references(() => airdrops.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    recipientCount: integer('recipient_count').notNull(),
    totalQty: qty('total_qty').notNull(),
  },
  (t) => [
    index('airdrop_txs_airdrop_id_idx').on(t.airdropId, t.createdAt, t.txHash),
    unique('airdrop_txs_tx_hash_airdrop_id_key').on(t.txHash, t.airdropId), // target of airdrop_recipients_tx_fk
    check('airdrop_txs_total_qty_check', wholeNonNegative('total_qty')),
    check('airdrop_txs_recipient_count_check', sql`${t.recipientCount} >= 0`),
  ],
)

export const airdropRecipients = pgTable(
  'airdrop_recipients',
  {
    txHash: text('tx_hash').notNull(),
    stakeKey: text('stake_key').notNull(),
    airdropId: text('airdrop_id').notNull(),
    qty: qty('qty').notNull(),
  },
  (t) => [
    primaryKey({ name: 'airdrop_recipients_pk', columns: [t.txHash, t.stakeKey] }),
    // (tx_hash, airdrop_id) must match the tx's own airdrop, so a recipient can't point at another airdrop's tx
    foreignKey({
      name: 'airdrop_recipients_tx_fk',
      columns: [t.txHash, t.airdropId],
      foreignColumns: [airdropTxs.txHash, airdropTxs.airdropId],
    }).onDelete('cascade'),
    index('airdrop_recipients_stake_key_idx').on(t.stakeKey),
    index('airdrop_recipients_airdrop_id_idx').on(t.airdropId, t.txHash, t.stakeKey),
    check('airdrop_recipients_qty_check', wholeNonNegative('qty')),
  ],
)

// A global (all server instances) fixed one-minute window per bucket, for write calls that spend
// chain API quota (#135). Counters only: no airdrop data.
export const writeRateLimits = pgTable('write_rate_limits', {
  bucket: text('bucket').primaryKey(),
  windowStart: ts('window_start').notNull(),
  count: integer('count').notNull(),
})

export type Token = typeof tokens.$inferSelect
export type NewToken = typeof tokens.$inferInsert
export type AirdropRow = typeof airdrops.$inferSelect
export type NewAirdropRow = typeof airdrops.$inferInsert
export type AirdropTxRow = typeof airdropTxs.$inferSelect
export type NewAirdropTxRow = typeof airdropTxs.$inferInsert
export type AirdropRecipientRow = typeof airdropRecipients.$inferSelect
export type NewAirdropRecipientRow = typeof airdropRecipients.$inferInsert
