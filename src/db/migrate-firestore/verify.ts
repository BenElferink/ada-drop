// Verifies Postgres against the Firestore source, recomputing expectations from the raw documents
// rather than from the transform's rows. Only differences the report explains (skipped documents,
// txs kept in an earlier airdrop) are allowed; anything else is a diff.
import { inArray } from 'drizzle-orm'
import { airdropRecipients, airdrops, airdropTxs } from '../schema'
import type { Db } from '../types'
import type { Decoded, SourceDoc } from './firestore-rest'
import { toWhole, type MigrationReport } from './transform'

export interface VerifyResult {
  ok: boolean
  checked: { airdrops: number; txs: number; recipients: number }
  diffs: string[]
}

interface Expected {
  createdAt: number
  creatorStakeKey: string
  tokenId: string
  totalQty: bigint
  txs: Map<string, Map<string, bigint>> // tx → stake key → qty (entries summed)
}

const asArray = (v: Decoded | undefined): Decoded[] => (Array.isArray(v) ? v : [])
const field = (v: Decoded, k: string): Decoded | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v[k] : undefined)

const expectedFromSource = (docs: SourceDoc[], report: MigrationReport) => {
  const skipped = new Set(report.skipped.map((s) => s.id))
  const dropped = new Set(report.sharedTxs.map((s) => `${s.droppedFrom}|${s.txHash}`))
  const expected = new Map<string, Expected>()

  for (const doc of docs) {
    if (skipped.has(doc.id)) continue
    const e: Expected = {
      createdAt: Number(doc.data.timestamp),
      creatorStakeKey: String(doc.data.stakeKey),
      tokenId: String(doc.data.tokenId),
      totalQty: 0n,
      txs: new Map(),
    }
    for (const r of asArray(doc.data.recipients)) {
      const txHash = String(field(r, 'txHash'))
      if (dropped.has(`${doc.id}|${txHash}`)) continue
      const stakeKey = String(field(r, 'stakeKey'))
      const qty = toWhole(field(r, 'quantity'))
      if (qty === null) throw new Error(`${doc.id}: unparseable quantity in a migrated document`)
      if (!e.txs.has(txHash)) e.txs.set(txHash, new Map())
      const byStake = e.txs.get(txHash)!
      byStake.set(stakeKey, (byStake.get(stakeKey) ?? 0n) + qty)
      e.totalQty += qty
    }
    expected.set(doc.id, e)
  }
  return { expected, skipped }
}

export const verify = async (db: Db, docs: SourceDoc[], report: MigrationReport): Promise<VerifyResult> => {
  const { expected, skipped } = expectedFromSource(docs, report)
  const diffs: string[] = []
  const checked = { airdrops: 0, txs: 0, recipients: 0 }

  const sourceIds = docs.map((d) => d.id)
  const ids = [...expected.keys()]

  const pgAirdrops = new Map<string, typeof airdrops.$inferSelect>()
  const pgTxs = new Map<string, (typeof airdropTxs.$inferSelect)[]>()
  const pgRecipients = new Map<string, (typeof airdropRecipients.$inferSelect)[]>()
  for (let i = 0; i < sourceIds.length; i += 500) {
    const batch = sourceIds.slice(i, i + 500)
    for (const a of await db.select().from(airdrops).where(inArray(airdrops.id, batch))) pgAirdrops.set(a.id, a)
    for (const t of await db.select().from(airdropTxs).where(inArray(airdropTxs.airdropId, batch))) {
      if (!pgTxs.has(t.airdropId)) pgTxs.set(t.airdropId, [])
      pgTxs.get(t.airdropId)!.push(t)
    }
    for (const r of await db.select().from(airdropRecipients).where(inArray(airdropRecipients.airdropId, batch))) {
      if (!pgRecipients.has(r.airdropId)) pgRecipients.set(r.airdropId, [])
      pgRecipients.get(r.airdropId)!.push(r)
    }
  }

  for (const id of skipped) if (pgAirdrops.has(id)) diffs.push(`${id}: skipped in the source but present in Postgres`)

  for (const id of ids) {
    const e = expected.get(id)!
    const a = pgAirdrops.get(id)
    if (!a) {
      diffs.push(`${id}: missing in Postgres`)
      continue
    }
    checked.airdrops++
    const txs = pgTxs.get(id) ?? []
    const recipients = pgRecipients.get(id) ?? []
    const expectedRecipientCount = [...e.txs.values()].reduce((n, m) => n + m.size, 0)

    // Airdrop row vs source
    if (a.createdAt.getTime() !== e.createdAt) diffs.push(`${id}: created_at ${a.createdAt.toISOString()} ≠ source ${new Date(e.createdAt).toISOString()}`)
    if (a.creatorStakeKey !== e.creatorStakeKey) diffs.push(`${id}: creator_stake_key ${a.creatorStakeKey} ≠ source ${e.creatorStakeKey}`)
    if (a.tokenId !== e.tokenId) diffs.push(`${id}: token_id ${a.tokenId} ≠ source ${e.tokenId}`)
    if (BigInt(a.totalQty) !== e.totalQty) diffs.push(`${id}: total_qty ${a.totalQty} ≠ source ${e.totalQty}`)
    if (a.recipientCount !== expectedRecipientCount) diffs.push(`${id}: recipient_count ${a.recipientCount} ≠ source ${expectedRecipientCount}`)
    if (a.txCount !== e.txs.size) diffs.push(`${id}: tx_count ${a.txCount} ≠ source ${e.txs.size}`)
    if (a.status !== 'completed') diffs.push(`${id}: status ${a.status} ≠ completed`)

    // Airdrop row vs its own children (denormalized counts and totals)
    const childTotal = recipients.reduce((s, r) => s + BigInt(r.qty), 0n)
    if (BigInt(a.totalQty) !== childTotal) diffs.push(`${id}: total_qty ${a.totalQty} ≠ sum of its recipient rows ${childTotal}`)
    if (a.recipientCount !== recipients.length) diffs.push(`${id}: recipient_count ${a.recipientCount} ≠ its ${recipients.length} recipient rows`)
    if (a.txCount !== txs.length) diffs.push(`${id}: tx_count ${a.txCount} ≠ its ${txs.length} tx rows`)

    // Txs
    for (const t of txs) {
      checked.txs++
      const expectedTx = e.txs.get(t.txHash)
      const rows = recipients.filter((r) => r.txHash === t.txHash)
      const rowsTotal = rows.reduce((s, r) => s + BigInt(r.qty), 0n)
      if (!expectedTx) diffs.push(`${id}: tx ${t.txHash} not in the source`)
      if (t.recipientCount !== rows.length) diffs.push(`${id}: tx ${t.txHash} recipient_count ${t.recipientCount} ≠ its ${rows.length} rows`)
      if (BigInt(t.totalQty) !== rowsTotal) diffs.push(`${id}: tx ${t.txHash} total_qty ${t.totalQty} ≠ its rows ${rowsTotal}`)
    }
    for (const txHash of e.txs.keys()) if (!txs.some((t) => t.txHash === txHash)) diffs.push(`${id}: tx ${txHash} missing in Postgres`)

    // Recipients, one by one
    const seen = new Set<string>()
    for (const r of recipients) {
      checked.recipients++
      const key = `${r.txHash}|${r.stakeKey}`
      seen.add(key)
      const qty = e.txs.get(r.txHash)?.get(r.stakeKey)
      if (qty === undefined) diffs.push(`${id}: recipient ${key} not in the source`)
      else if (qty !== BigInt(r.qty)) diffs.push(`${id}: recipient ${key} qty ${r.qty} ≠ source ${qty}`)
    }
    for (const [txHash, byStake] of e.txs)
      for (const stakeKey of byStake.keys()) if (!seen.has(`${txHash}|${stakeKey}`)) diffs.push(`${id}: recipient ${txHash}|${stakeKey} missing in Postgres`)
  }

  return { ok: diffs.length === 0, checked, diffs }
}
