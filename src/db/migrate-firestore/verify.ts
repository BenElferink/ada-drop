// Verifies Postgres against the Firestore source. Expectations are recomputed from the raw
// documents, not taken from the transform's rows: every skip and every dropped tx the report
// claims is re-checked against the source and Postgres. Anything not explained is a diff.
import { inArray } from 'drizzle-orm'
import { airdropRecipients, airdrops, airdropTxs, tokens } from '../schema'
import type { Db } from '../types'
import type { Decoded, SourceDoc } from './firestore-rest'
import type { MigrationReport } from './transform'

/** Diff kinds a run may accept explicitly (they are then listed, not failed). */
export const ACCEPTABLE = ['invalid', 'shared-diff'] as const
export type Acceptable = (typeof ACCEPTABLE)[number]

export interface VerifyResult {
  ok: boolean
  /** `airdrops` includes the `legacy` (summary-only) ones. */
  checked: { airdrops: number; legacy: number; txs: number; recipients: number; tokens: number }
  diffs: string[]
  /** Diffs of a kind passed in `accept`: reported, not failed. */
  accepted: string[]
  /** Not wrong, but worth a look (e.g. Postgres airdrops the source no longer has). */
  warnings: string[]
}

type Obj = { [key: string]: Decoded }
type QtyMap = Map<string, bigint> // stake key → qty (entries summed)

const isObj = (v: Decoded | undefined): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: Decoded | undefined) => (typeof v === 'string' ? v : '')
const at = (v: Decoded | undefined, k: string) => (isObj(v) ? v[k] : undefined)

// Deliberately not shared with transform.ts, so a parsing bug can't hit both sides.
const rawWhole = (v: Decoded | undefined): bigint => {
  if (typeof v === 'bigint' && v >= 0n) return v
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v)
  throw new Error(`unparseable quantity ${String(v)}`)
}

/** A legacy document's total: as recorded, a float rounded to the nearest whole unit. */
const rawLegacyTotal = (doc: SourceDoc): bigint => {
  const v = at(doc.data.tokenAmount, 'onChain')
  if (typeof v === 'bigint' && v >= 0n) return v
  // Rounded from the decimal text (half up), not with Math.round as transform.ts does.
  const m = typeof v === 'number' && v >= 0 ? /^(\d+)(?:\.(\d))?\d*$/.exec(String(v)) : null
  if (m) return BigInt(m[1]) + (m[2] && m[2] >= '5' ? 1n : 0n)
  throw new Error(`unparseable legacy total ${String(v)}`)
}

const rawRecipients = (doc: SourceDoc): Decoded[] => (Array.isArray(doc.data.recipients) ? doc.data.recipients : [])

/** tx → stake key → summed qty, straight from the raw document. */
const rawTxs = (doc: SourceDoc) => {
  const txs = new Map<string, QtyMap>()
  for (const r of rawRecipients(doc)) {
    const txHash = str(at(r, 'txHash'))
    const stakeKey = str(at(r, 'stakeKey'))
    if (!txs.has(txHash)) txs.set(txHash, new Map())
    const m = txs.get(txHash)!
    m.set(stakeKey, (m.get(stakeKey) ?? 0n) + rawWhole(at(r, 'quantity')))
  }
  return txs
}

const sameMap = (a: QtyMap, b: QtyMap) => a.size === b.size && [...a].every(([k, q]) => b.get(k) === q)
const sumMap = (m: QtyMap) => [...m.values()].reduce((s, q) => s + q, 0n)

const byTimeThenId = (a: SourceDoc, b: SourceDoc) =>
  Number(a.data.timestamp) - Number(b.data.timestamp) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export const verify = async (
  db: Db,
  docs: SourceDoc[],
  report: MigrationReport,
  opts: { accept?: readonly Acceptable[] } = {},
): Promise<VerifyResult> => {
  const accept = new Set(opts.accept ?? [])
  const diffs: string[] = []
  const accepted: string[] = []
  const warnings: string[] = []
  const flag = (kind: Acceptable, msg: string) => (accept.has(kind) ? accepted : diffs).push(msg)
  // rawTxs once per document; a quantity this side can't parse is a diff, not a crash
  const txsCache = new Map<string, Map<string, QtyMap>>()
  const txsOf = (doc: SourceDoc) => {
    if (!txsCache.has(doc.id)) {
      try {
        txsCache.set(doc.id, rawTxs(doc))
      } catch (error) {
        diffs.push(`${doc.id}: ${(error as Error).message}`)
        txsCache.set(doc.id, new Map())
      }
    }
    return new Map(txsCache.get(doc.id))
  }
  const checked = { airdrops: 0, legacy: 0, txs: 0, recipients: 0, tokens: 0 }

  const skips = new Map(report.skipped.map((s) => [s.id, s]))
  const dropped = new Map<string, Set<string>>() // doc → tx hashes the report says were kept elsewhere
  for (const s of report.sharedTxs) {
    if (!dropped.has(s.droppedFrom)) dropped.set(s.droppedFrom, new Set())
    dropped.get(s.droppedFrom)!.add(s.txHash)
  }
  const sourceById = new Map(docs.map((d) => [d.id, d]))

  // ---- Postgres rows for every source id ----
  const sourceIds = [...sourceById.keys()]
  const pgAirdrops = new Map<string, typeof airdrops.$inferSelect>()
  const pgTxs = new Map<string, (typeof airdropTxs.$inferSelect)[]>()
  const pgRecipients = new Map<string, Map<string, QtyMap>>() // airdrop → tx → stake → qty
  const pgRecipientRows = new Map<string, number>() // airdrop → row count
  for (let i = 0; i < sourceIds.length; i += 500) {
    const batch = sourceIds.slice(i, i + 500)
    for (const a of await db.select().from(airdrops).where(inArray(airdrops.id, batch))) pgAirdrops.set(a.id, a)
    for (const t of await db.select().from(airdropTxs).where(inArray(airdropTxs.airdropId, batch))) {
      if (!pgTxs.has(t.airdropId)) pgTxs.set(t.airdropId, [])
      pgTxs.get(t.airdropId)!.push(t)
    }
    for (const r of await db.select().from(airdropRecipients).where(inArray(airdropRecipients.airdropId, batch))) {
      if (!pgRecipients.has(r.airdropId)) pgRecipients.set(r.airdropId, new Map())
      const byTx = pgRecipients.get(r.airdropId)!
      if (!byTx.has(r.txHash)) byTx.set(r.txHash, new Map())
      byTx.get(r.txHash)!.set(r.stakeKey, BigInt(r.qty))
      pgRecipientRows.set(r.airdropId, (pgRecipientRows.get(r.airdropId) ?? 0) + 1)
    }
  }

  const notInSource = (await db.select({ id: airdrops.id }).from(airdrops)).map((a) => a.id).filter((id) => !sourceById.has(id))
  if (notInSource.length)
    warnings.push(`${notInSource.length} Postgres airdrops are not in the source (deleted in Firestore, or written by the app): ${notInSource.slice(0, 10).join(', ')}${notInSource.length > 10 ? ', …' : ''}`)

  // ---- Every tx the report says was dropped must exist, identical, under the airdrop that kept it ----
  for (const s of report.sharedTxs) {
    const source = sourceById.get(s.droppedFrom)
    const droppedCopy = source ? txsOf(source).get(s.txHash) : undefined
    const keptCopy = pgRecipients.get(s.keptIn)?.get(s.txHash)
    if (!droppedCopy) diffs.push(`${s.droppedFrom}: report drops tx ${s.txHash}, which the source document does not have`)
    else if (!keptCopy) diffs.push(`${s.droppedFrom}: tx ${s.txHash} dropped as kept in ${s.keptIn}, but Postgres has no such tx there`)
    else if (!sameMap(droppedCopy, keptCopy))
      flag(
        'shared-diff',
        `${s.droppedFrom}: tx ${s.txHash} dropped, but its recipients (${droppedCopy.size}, total ${sumMap(droppedCopy)}) differ from the copy kept in ${s.keptIn} (${keptCopy.size}, total ${sumMap(keptCopy)})`,
      )
  }

  // ---- Each source document ----
  const migratedTokenIds = new Set<string>()
  for (const doc of docs) {
    const id = doc.id
    const skip = skips.get(id)
    const a = pgAirdrops.get(id)

    if (skip) {
      if (a) diffs.push(`${id}: skipped (${skip.reason}) but present in Postgres`)
      if (skip.reason === 'invalid') flag('invalid', `${id}: not migrated, invalid document: ${skip.detail}`)
      if (skip.reason === 'duplicate') {
        const txs = [...txsOf(doc).keys()]
        const keptElsewhere = dropped.get(id) ?? new Set()
        if (!txs.length || txs.some((t) => !keptElsewhere.has(t))) diffs.push(`${id}: skipped as duplicate, but not every tx is recorded by an earlier airdrop`)
      }
      if (skip.reason === 'zero-total') {
        // 0, or a float that rounds to 0 (compared directly: tiny floats print as 1e-7)
        const v = at(doc.data.tokenAmount, 'onChain')
        const zero = v === 0n || (typeof v === 'number' && v >= 0 && v < 0.5)
        if (rawRecipients(doc).length || !zero) diffs.push(`${id}: skipped as a zero-total write bug, but the source records recipients or a non-zero total`)
      }
      continue
    }

    migratedTokenIds.add(str(doc.data.tokenId))

    // A document without recipients: a legacy, summary-only airdrop with no tx or recipient rows.
    if (!rawRecipients(doc).length) {
      if (!a) {
        diffs.push(`${id}: missing in Postgres (legacy)`)
        continue
      }
      checked.airdrops++
      checked.legacy++
      let want: bigint | null = null
      try {
        want = rawLegacyTotal(doc)
      } catch (error) {
        diffs.push(`${id}: ${(error as Error).message}`)
      }
      if (!a.legacy) diffs.push(`${id}: has no recipients in the source, but is not legacy in Postgres`)
      if (a.createdAt.getTime() !== Number(doc.data.timestamp)) diffs.push(`${id}: created_at ${a.createdAt.toISOString()} ≠ source ${String(doc.data.timestamp)}`)
      if (a.creatorStakeKey !== str(doc.data.stakeKey)) diffs.push(`${id}: creator_stake_key ${a.creatorStakeKey} ≠ source ${str(doc.data.stakeKey)}`)
      if (a.tokenId !== str(doc.data.tokenId)) diffs.push(`${id}: token_id ${a.tokenId} ≠ source ${str(doc.data.tokenId)}`)
      if (want !== null && BigInt(a.totalQty) !== want) diffs.push(`${id}: total_qty ${a.totalQty} ≠ source ${want} (legacy)`)
      if (a.recipientCount !== 0 || a.txCount !== 0) diffs.push(`${id}: legacy, but recipient_count ${a.recipientCount} / tx_count ${a.txCount} ≠ 0`)
      if (a.status !== 'completed') diffs.push(`${id}: status ${a.status} ≠ completed`)
      if (a.method !== null) diffs.push(`${id}: method ${a.method} ≠ null`)
      if (pgTxs.get(id)?.length || pgRecipientRows.get(id)) diffs.push(`${id}: legacy, but Postgres holds ${pgTxs.get(id)?.length ?? 0} txs and ${pgRecipientRows.get(id) ?? 0} recipients for it`)
      continue
    }

    const txsExpected = txsOf(doc)
    for (const t of dropped.get(id) ?? []) txsExpected.delete(t)
    if (!txsExpected.size) diffs.push(`${id}: migrated without any tx of its own`)

    if (!a) {
      diffs.push(`${id}: missing in Postgres`)
      continue
    }
    checked.airdrops++
    const txs = pgTxs.get(id) ?? []
    const recipients = pgRecipients.get(id) ?? new Map<string, QtyMap>()
    const expectedTotal = [...txsExpected.values()].reduce((s, m) => s + sumMap(m), 0n)
    const expectedCount = [...txsExpected.values()].reduce((n, m) => n + m.size, 0)
    const rowCount = pgRecipientRows.get(id) ?? 0
    const rowTotal = [...recipients.values()].reduce((s, m) => s + sumMap(m), 0n)

    // Airdrop row vs source
    if (a.createdAt.getTime() !== Number(doc.data.timestamp)) diffs.push(`${id}: created_at ${a.createdAt.toISOString()} ≠ source ${String(doc.data.timestamp)}`)
    if (a.creatorStakeKey !== str(doc.data.stakeKey)) diffs.push(`${id}: creator_stake_key ${a.creatorStakeKey} ≠ source ${str(doc.data.stakeKey)}`)
    if (a.tokenId !== str(doc.data.tokenId)) diffs.push(`${id}: token_id ${a.tokenId} ≠ source ${str(doc.data.tokenId)}`)
    if (BigInt(a.totalQty) !== expectedTotal) diffs.push(`${id}: total_qty ${a.totalQty} ≠ source ${expectedTotal}`)
    if (a.recipientCount !== expectedCount) diffs.push(`${id}: recipient_count ${a.recipientCount} ≠ source ${expectedCount}`)
    if (a.txCount !== txsExpected.size) diffs.push(`${id}: tx_count ${a.txCount} ≠ source ${txsExpected.size}`)
    if (a.status !== 'completed') diffs.push(`${id}: status ${a.status} ≠ completed`)
    if (a.legacy) diffs.push(`${id}: legacy in Postgres, but the source records recipients`)

    // Airdrop row vs its own children
    if (BigInt(a.totalQty) !== rowTotal) diffs.push(`${id}: total_qty ${a.totalQty} ≠ sum of its recipient rows ${rowTotal}`)
    if (a.recipientCount !== rowCount) diffs.push(`${id}: recipient_count ${a.recipientCount} ≠ its ${rowCount} recipient rows`)
    if (a.txCount !== txs.length) diffs.push(`${id}: tx_count ${a.txCount} ≠ its ${txs.length} tx rows`)

    // Txs
    for (const t of txs) {
      checked.txs++
      const rows = recipients.get(t.txHash) ?? new Map()
      if (!txsExpected.has(t.txHash)) diffs.push(`${id}: tx ${t.txHash} not in the source`)
      if (t.createdAt.getTime() !== Number(doc.data.timestamp)) diffs.push(`${id}: tx ${t.txHash} created_at ${t.createdAt.toISOString()} ≠ source ${String(doc.data.timestamp)}`)
      if (t.recipientCount !== rows.size) diffs.push(`${id}: tx ${t.txHash} recipient_count ${t.recipientCount} ≠ its ${rows.size} rows`)
      if (BigInt(t.totalQty) !== sumMap(rows)) diffs.push(`${id}: tx ${t.txHash} total_qty ${t.totalQty} ≠ its rows ${sumMap(rows)}`)
    }
    for (const txHash of txsExpected.keys()) if (!txs.some((t) => t.txHash === txHash)) diffs.push(`${id}: tx ${txHash} missing in Postgres`)

    // Recipients, one by one
    for (const [txHash, rows] of recipients)
      for (const [stakeKey, qty] of rows) {
        checked.recipients++
        const want = txsExpected.get(txHash)?.get(stakeKey)
        if (want === undefined) diffs.push(`${id}: recipient ${txHash}|${stakeKey} not in the source`)
        else if (want !== qty) diffs.push(`${id}: recipient ${txHash}|${stakeKey} qty ${qty} ≠ source ${want}`)
      }
    for (const [txHash, want] of txsExpected)
      for (const stakeKey of want.keys()) if (!recipients.get(txHash)?.has(stakeKey)) diffs.push(`${id}: recipient ${txHash}|${stakeKey} missing in Postgres`)
  }

  // ---- Tokens: each migrated token matches its latest valid source document ----
  const ids = [...migratedTokenIds]
  const pgTokens = new Map(
    (ids.length ? await db.select().from(tokens).where(inArray(tokens.tokenId, ids)) : []).map((t) => [t.tokenId, t]),
  )
  const validDecimals = (d: SourceDoc) => {
    const v = at(d.data.tokenAmount, 'decimals')
    const n = typeof v === 'bigint' ? Number(v) : v
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255 ? n : null
  }
  for (const tokenId of ids) {
    const ofToken = docs.filter((d) => str(d.data.tokenId) === tokenId && skips.get(d.id)?.reason !== 'invalid').sort(byTimeThenId)
    const latest = ofToken[ofToken.length - 1]
    const name = at(latest.data, 'tokenName')
    const want = {
      name: str(at(name, 'display')) || str(at(name, 'onChain')) || str(at(name, 'ticker')) || tokenId,
      ticker: str(at(name, 'ticker')),
      decimals: validDecimals(latest) ?? [...ofToken].reverse().map(validDecimals).find((d) => d !== null) ?? 0,
      thumb: str(latest.data.thumb),
    }
    const t = pgTokens.get(tokenId)
    if (!t) {
      diffs.push(`token ${tokenId}: missing in Postgres`)
      continue
    }
    checked.tokens++
    if (t.updatedAt.getTime() > Number(latest.data.timestamp)) {
      warnings.push(`token ${tokenId}: Postgres holds newer metadata (${t.updatedAt.toISOString()}) than the source; left as is`)
      continue
    }
    for (const k of ['name', 'ticker', 'decimals', 'thumb'] as const)
      if (t[k] !== want[k]) diffs.push(`token ${tokenId}: ${k} ${JSON.stringify(t[k]).slice(0, 80)} ≠ source ${JSON.stringify(want[k]).slice(0, 80)}`)
  }

  return { ok: diffs.length === 0, checked, diffs, accepted, warnings }
}
