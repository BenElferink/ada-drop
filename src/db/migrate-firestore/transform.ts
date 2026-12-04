// Pure transform: Firestore `airdrops` documents → rows for tokens, airdrops, airdrop_txs and
// airdrop_recipients, plus a report of everything skipped, merged or dropped. No I/O.
import type { NewAirdropRecipientRow, NewAirdropRow, NewAirdropTxRow, NewToken } from '../schema'
import type { Decoded, SourceDoc } from './firestore-rest'

export type SkipReason = 'invalid' | 'zero-total' | 'no-recipients' | 'duplicate'

export interface MigrationReport {
  source: { docs: number; recipientEntries: number; txHashes: number }
  migrated: { tokens: number; airdrops: number; txs: number; recipients: number }
  /** Documents not migrated, by reason. */
  skipped: { id: string; reason: SkipReason; detail: string }[]
  /** Entries of one (tx, stake key) inside one document, merged into one row by summing quantities. */
  merged: { airdropId: string; txHash: string; stakeKey: string; entries: number; qty: string; sameQty: boolean }[]
  /** A tx hash already recorded by an earlier document: kept there, dropped here (a tx belongs to one airdrop). */
  sharedTxs: { txHash: string; keptIn: string; droppedFrom: string; entries: number; qty: string; sameAsKept: boolean }[]
  /** Tokens whose documents disagree on decimals (the latest document wins). */
  decimalsConflicts: { tokenId: string; decimals: number[] }[]
  /** Tokens with no valid decimals in any document: stored as 0. */
  decimalsMissing: string[]
  /** Migrated airdrops whose recorded `tokenAmount.onChain` differs from the sum of their recipients. Informational: total_qty is the sum. */
  recordedTotalGaps: { airdropId: string; recorded: string; migrated: string; kind: RecordedGapKind }[]
}

/** float: the recorded total is not a whole number · under / over: the recipients add up to less / more than recorded. */
export type RecordedGapKind = 'float' | 'under' | 'over'

export interface MigrationPlan {
  tokens: NewToken[]
  airdrops: NewAirdropRow[]
  txs: NewAirdropTxRow[]
  recipients: NewAirdropRecipientRow[]
  report: MigrationReport
}

interface ParsedRecipient {
  stakeKey: string
  txHash: string
  qty: bigint
}

interface ParsedAirdrop {
  id: string
  timestamp: number
  creatorStakeKey: string
  tokenId: string
  name: string
  ticker: string
  decimals: number | null
  thumb: string
  /** `tokenAmount.onChain` as recorded (may be a float in old documents). */
  recordedTotal: bigint | number
  recipients: ParsedRecipient[]
}

type Obj = { [key: string]: Decoded }

const isObj = (v: Decoded | undefined): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: Decoded | undefined) => (typeof v === 'string' ? v : '')

/** A whole, non-negative quantity, or null. Doubles count only when they are exact integers. */
export const toWhole = (v: Decoded | undefined): bigint | null => {
  if (typeof v === 'bigint') return v >= 0n ? v : null
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v)
  return null
}

const toNumber = (v: Decoded | undefined): number | null => {
  if (typeof v === 'bigint') return Number(v)
  if (typeof v === 'number' && Number.isFinite(v)) return v
  return null
}

const parse = (doc: SourceDoc): ParsedAirdrop | string => {
  const d = doc.data
  const timestamp = toNumber(d.timestamp)
  if (timestamp === null || !Number.isSafeInteger(timestamp) || timestamp <= 0) return 'timestamp is not a positive integer'

  const creatorStakeKey = str(d.stakeKey)
  if (!creatorStakeKey) return 'stakeKey is missing'

  const tokenId = str(d.tokenId)
  if (!tokenId) return 'tokenId is missing'

  const tokenName = isObj(d.tokenName) ? d.tokenName : {}
  const tokenAmount = isObj(d.tokenAmount) ? d.tokenAmount : {}
  const decimalsNum = toNumber(tokenAmount.decimals)
  const decimals = decimalsNum !== null && Number.isInteger(decimalsNum) && decimalsNum >= 0 && decimalsNum <= 255 ? decimalsNum : null

  const recorded = tokenAmount.onChain
  const recordedTotal = typeof recorded === 'bigint' || typeof recorded === 'number' ? recorded : 0

  const rawRecipients = d.recipients === undefined || d.recipients === null ? [] : d.recipients
  if (!Array.isArray(rawRecipients)) return 'recipients is not an array'

  const recipients: ParsedRecipient[] = []
  for (const [i, r] of rawRecipients.entries()) {
    if (!isObj(r)) return `recipients[${i}] is not an object`
    const stakeKey = str(r.stakeKey)
    const txHash = str(r.txHash)
    const qty = toWhole(r.quantity)
    if (!stakeKey) return `recipients[${i}].stakeKey is missing`
    if (!txHash) return `recipients[${i}].txHash is missing`
    if (qty === null) return `recipients[${i}].quantity is not a whole non-negative number (${String(r.quantity)})`
    recipients.push({ stakeKey, txHash, qty })
  }

  return {
    id: doc.id,
    timestamp,
    creatorStakeKey,
    tokenId,
    name: str(tokenName.display) || str(tokenName.onChain) || str(tokenName.ticker) || tokenId,
    ticker: str(tokenName.ticker),
    decimals,
    thumb: str(d.thumb),
    recordedTotal,
    recipients,
  }
}

const byTimeThenId = (a: { timestamp: number; id: string }, b: { timestamp: number; id: string }) =>
  a.timestamp - b.timestamp || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

const sum = (xs: bigint[]) => xs.reduce((s, x) => s + x, 0n)

/** Recipients grouped by tx, then by stake key (entries kept in source order). */
const groupRecipients = (recipients: ParsedRecipient[]) => {
  const txs = new Map<string, Map<string, bigint[]>>()
  for (const r of recipients) {
    if (!txs.has(r.txHash)) txs.set(r.txHash, new Map())
    const byStake = txs.get(r.txHash)!
    if (!byStake.has(r.stakeKey)) byStake.set(r.stakeKey, [])
    byStake.get(r.stakeKey)!.push(r.qty)
  }
  return txs
}

const isZeroTotal = (t: bigint | number) => (typeof t === 'bigint' ? t === 0n : !t)

export const transform = (docs: SourceDoc[]): MigrationPlan => {
  const report: MigrationReport = {
    source: { docs: docs.length, recipientEntries: 0, txHashes: 0 },
    migrated: { tokens: 0, airdrops: 0, txs: 0, recipients: 0 },
    skipped: [],
    merged: [],
    sharedTxs: [],
    decimalsConflicts: [],
    decimalsMissing: [],
    recordedTotalGaps: [],
  }

  const parsed: ParsedAirdrop[] = []
  const allTxHashes = new Set<string>()
  for (const doc of docs) {
    const rawRecipients = doc.data.recipients
    if (Array.isArray(rawRecipients)) {
      report.source.recipientEntries += rawRecipients.length
      for (const r of rawRecipients) if (isObj(r) && str(r.txHash)) allTxHashes.add(str(r.txHash))
    }

    const p = parse(doc)
    if (typeof p === 'string') report.skipped.push({ id: doc.id, reason: 'invalid', detail: p })
    else parsed.push(p)
  }
  report.source.txHashes = allTxHashes.size
  parsed.sort(byTimeThenId)

  const airdrops: NewAirdropRow[] = []
  const txs: NewAirdropTxRow[] = []
  const recipients: NewAirdropRecipientRow[] = []
  // tx hash → the airdrop it was kept in, with its merged recipients (to compare duplicates)
  const txOwner = new Map<string, { airdropId: string; byStake: Map<string, bigint> }>()
  const migratedTokenIds = new Set<string>()

  for (const a of parsed) {
    if (isZeroTotal(a.recordedTotal)) {
      report.skipped.push({ id: a.id, reason: 'zero-total', detail: `tokenAmount.onChain is ${String(a.recordedTotal)} (hidden on the homepage); ${a.recipients.length} recipients` })
      continue
    }
    if (!a.recipients.length) {
      report.skipped.push({ id: a.id, reason: 'no-recipients', detail: `no recipients recorded (tokenAmount.onChain ${String(a.recordedTotal)})` })
      continue
    }

    const kept: { txHash: string; byStake: Map<string, bigint> }[] = []
    for (const [txHash, byStakeEntries] of groupRecipients(a.recipients)) {
      const byStake = new Map<string, bigint>()
      for (const [stakeKey, qtys] of byStakeEntries) {
        const qty = sum(qtys)
        byStake.set(stakeKey, qty)
        if (qtys.length > 1)
          report.merged.push({ airdropId: a.id, txHash, stakeKey, entries: qtys.length, qty: qty.toString(), sameQty: qtys.every((q) => q === qtys[0]) })
      }

      const owner = txOwner.get(txHash)
      if (owner) {
        const sameAsKept = owner.byStake.size === byStake.size && [...byStake].every(([k, q]) => owner.byStake.get(k) === q)
        report.sharedTxs.push({
          txHash,
          keptIn: owner.airdropId,
          droppedFrom: a.id,
          entries: [...byStakeEntries.values()].reduce((n, q) => n + q.length, 0),
          qty: sum([...byStake.values()]).toString(),
          sameAsKept,
        })
        continue
      }
      kept.push({ txHash, byStake })
    }

    if (!kept.length) {
      const owners = [...new Set(report.sharedTxs.filter((s) => s.droppedFrom === a.id).map((s) => s.keptIn))]
      report.skipped.push({ id: a.id, reason: 'duplicate', detail: `every tx is already recorded by ${owners.join(', ')}` })
      continue
    }

    const createdAt = new Date(a.timestamp)
    let totalQty = 0n
    let recipientCount = 0
    for (const { txHash, byStake } of kept) {
      txOwner.set(txHash, { airdropId: a.id, byStake })
      const txTotal = sum([...byStake.values()])
      totalQty += txTotal
      recipientCount += byStake.size
      txs.push({ txHash, airdropId: a.id, createdAt, recipientCount: byStake.size, totalQty: txTotal.toString() })
      for (const [stakeKey, qty] of [...byStake].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)))
        recipients.push({ txHash, stakeKey, airdropId: a.id, qty: qty.toString() })
    }

    airdrops.push({
      id: a.id,
      createdAt,
      creatorStakeKey: a.creatorStakeKey,
      tokenId: a.tokenId,
      method: null, // Firestore never stored the method
      totalQty: totalQty.toString(),
      recipientCount,
      txCount: kept.length,
      status: 'completed',
    })
    migratedTokenIds.add(a.tokenId)

    const recorded = typeof a.recordedTotal === 'bigint' ? a.recordedTotal.toString() : String(a.recordedTotal)
    if (recorded !== totalQty.toString()) {
      const kind: RecordedGapKind =
        typeof a.recordedTotal === 'number' && !Number.isInteger(a.recordedTotal) ? 'float' : totalQty < BigInt(a.recordedTotal) ? 'under' : 'over'
      report.recordedTotalGaps.push({ airdropId: a.id, recorded, migrated: totalQty.toString(), kind })
    }
  }

  // Token metadata: the latest document for each token wins (every document, migrated or not).
  const tokens: NewToken[] = []
  for (const tokenId of [...migratedTokenIds].sort()) {
    const docsOfToken = parsed.filter((p) => p.tokenId === tokenId) // already oldest first
    const latest = docsOfToken[docsOfToken.length - 1]
    const decimalsSeen = [...new Set(docsOfToken.map((p) => p.decimals).filter((d): d is number => d !== null))].sort((x, y) => x - y)
    if (decimalsSeen.length > 1) report.decimalsConflicts.push({ tokenId, decimals: decimalsSeen })
    const decimals = latest.decimals ?? [...docsOfToken].reverse().find((p) => p.decimals !== null)?.decimals ?? null
    if (decimals === null) report.decimalsMissing.push(tokenId)

    tokens.push({ tokenId, name: latest.name, ticker: latest.ticker, decimals: decimals ?? 0, thumb: latest.thumb, updatedAt: new Date(latest.timestamp) })
  }

  report.migrated = { tokens: tokens.length, airdrops: airdrops.length, txs: txs.length, recipients: recipients.length }
  return { tokens, airdrops, txs, recipients, report }
}
