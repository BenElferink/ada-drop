// Copies Firestore `airdrops` into Postgres (tokens, airdrops, airdrop_txs, airdrop_recipients) and
// verifies the result. Re-runnable: a second run over the same source changes nothing.
// Firestore is only read (REST GETs); nothing is ever written to or deleted from it.
//
//   npm run db:migrate-firestore -- [options]
//
//   --export <file>   save the raw Firestore documents to <file> and stop (no database needed)
//   --from <file>     read documents from an export file instead of Firestore
//   --dry-run         transform, load and verify inside a transaction, then roll back
//   --verify-only     compare Postgres to the source without writing
//   --report <file>   write the full report (skips, merges, dropped txs, total gaps) as JSON
//   --accept <kinds>  comma-separated diff kinds to accept instead of failing: invalid (documents
//                     that could not be parsed), shared-diff (a tx recorded by two documents with
//                     different recipients; the earlier one's copy is kept). Review them first.
//
// Documents without recipients (Firestore stored none before 2025-02) are copied as legacy,
// summary-only airdrops: their recorded total (a float rounded to a whole unit), no txs or recipients.
// Skipped: documents whose every tx is already recorded by an earlier one (duplicates), and documents
// with no recipients and a total of 0 (old write bugs; the old site hid them).
//   --allow-remote    required when DATABASE_URL is not on localhost (e.g. Neon)
//
// Run it only before the app writes airdrops to Postgres: a run rewrites the airdrops it copied
// (and their txs and recipients) to match Firestore exactly.
//
// Env: DATABASE_URL; NEXT_PUBLIC_FIREBASE_PROJECT_ID and NEXT_PUBLIC_FIREBASE_API_KEY unless --from.
// .env.local and .env are loaded when present (variables already set win).
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { getDb, isLocalUrl } from '../src/db/client'
import {
  ACCEPTABLE,
  decodeDocuments,
  listCollection,
  runMigration,
  totalChanges,
  transform,
  verify,
  type Acceptable,
  type FsDocument,
  type MigrationReport,
  type VerifyResult,
} from '../src/db/migrate-firestore'

const { values: args } = parseArgs({
  options: {
    export: { type: 'string' },
    from: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    'verify-only': { type: 'boolean', default: false },
    report: { type: 'string' },
    accept: { type: 'string', default: '' },
    'allow-remote': { type: 'boolean', default: false },
  },
})

for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file)

const accept = args.accept.split(',').filter(Boolean) as Acceptable[]
for (const kind of accept) if (!ACCEPTABLE.includes(kind)) throw new Error(`--accept: unknown kind ${kind} (known: ${ACCEPTABLE.join(', ')})`)

const readSource = async (): Promise<FsDocument[]> => {
  if (args.from) {
    const parsed = JSON.parse(readFileSync(args.from, 'utf8')) as FsDocument[] | { documents: FsDocument[] }
    return Array.isArray(parsed) ? parsed : parsed.documents
  }
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY
  if (!projectId || !apiKey) throw new Error('Set NEXT_PUBLIC_FIREBASE_PROJECT_ID and NEXT_PUBLIC_FIREBASE_API_KEY, or pass --from <export>')
  return listCollection({ projectId, apiKey, collection: 'airdrops' })
}

const printReport = (r: MigrationReport) => {
  const bySkip = Object.entries(Object.groupBy(r.skipped, (s) => s.reason)).map(([k, v]) => `${k} ${v!.length}`)
  console.log(`Source:   ${r.source.docs} airdrops, ${r.source.recipientEntries} recipient entries, ${r.source.txHashes} tx hashes`)
  console.log(`Migrate:  ${r.migrated.airdrops} airdrops (${r.migrated.legacy} legacy, summary only), ${r.migrated.txs} txs, ${r.migrated.recipients} recipients, ${r.migrated.tokens} tokens`)
  console.log(`Skipped:  ${r.skipped.length} airdrops (${bySkip.join(', ') || 'none'})`)
  for (const s of r.skipped) console.log(`  ${s.id} ${s.reason}: ${s.detail}`)
  console.log(`Merged:   ${r.merged.length} duplicate (tx, stake key) entries summed (${r.merged.filter((m) => !m.sameQty).length} with differing quantities)`)
  console.log(`Dropped:  ${r.sharedTxs.length} txs already recorded by an earlier airdrop`)
  for (const s of r.sharedTxs) console.log(`  ${s.txHash} kept in ${s.keptIn}, dropped from ${s.droppedFrom} (${s.sameAsKept ? 'identical recipients' : 'DIFFERENT recipients'})`)
  if (r.decimalsMissing.length) console.log(`Decimals: no valid decimals for ${r.decimalsMissing.join(', ')}: stored as 0`)
  if (r.decimalsConflicts.length) console.log(`Decimals: ${r.decimalsConflicts.map((c) => `${c.tokenId} ${c.decimals.join('/')}`).join('; ')}`)
  for (const l of r.legacyLookalikes)
    console.log(`Lookalike: legacy ${l.airdropId} matches ${l.earlier} (creator, token, total ${l.totalQty}) ${l.seconds}s later; both kept`)
  for (const l of r.legacyRounded) console.log(`Rounded:  legacy ${l.airdropId} records a total of ${l.recorded}: stored as ${l.migrated}`)
  const gaps = Object.entries(Object.groupBy(r.recordedTotalGaps, (g) => g.kind)).map(([k, v]) => `${k} ${v!.length}`)
  console.log(`Info:     ${r.recordedTotalGaps.length} migrated airdrops record a tokenAmount.onChain that differs from their recipients' sum (${gaps.join(', ') || 'none'}); total_qty uses the sum`)
}

const printVerification = (v: VerifyResult) => {
  const c = v.checked
  console.log(`Verify:   ${v.ok ? 'OK' : `${v.diffs.length} DIFFS`} (checked ${c.airdrops} airdrops incl. ${c.legacy} legacy, ${c.txs} txs, ${c.recipients} recipients, ${c.tokens} tokens)`)
  for (const d of v.diffs.slice(0, 50)) console.log(`  ${d}`)
  if (v.diffs.length > 50) console.log(`  … ${v.diffs.length - 50} more (see --report)`)
  for (const a of v.accepted) console.log(`  accepted: ${a}`)
  for (const w of v.warnings) console.log(`  warning: ${w}`)
}

const main = async () => {
  const raw = await readSource()
  console.log(`Read ${raw.length} Firestore documents${args.from ? ` from ${args.from}` : ''}`)

  if (args.export) {
    writeFileSync(args.export, JSON.stringify(raw))
    console.log(`Exported to ${args.export}`)
    return 0
  }

  const docs = decodeDocuments(raw)
  const plan = transform(docs)
  printReport(plan.report)

  const writeReport = (extra: object) => {
    if (args.report) writeFileSync(args.report, JSON.stringify({ ...plan.report, ...extra }, null, 2))
  }

  const url = process.env.DATABASE_URL
  if (!url) {
    if (!args['dry-run']) throw new Error('Set DATABASE_URL (or pass --dry-run to only transform)')
    console.log('Dry run without DATABASE_URL: nothing loaded or verified')
    writeReport({})
    return 0
  }
  if (!isLocalUrl(url) && !args['allow-remote']) throw new Error('DATABASE_URL is not local: pass --allow-remote to migrate into it')
  const db = getDb()!

  if (args['verify-only']) {
    const verification = await verify(db, docs, plan.report, { accept })
    printVerification(verification)
    writeReport({ verification })
    return verification.ok ? 0 : 1
  }

  const run = await runMigration(db, docs, { dryRun: args['dry-run'], accept })
  const c = run.counts
  const line = (name: string, t: { inserted: number; updated: number; deleted: number }) =>
    console.log(`  ${name.padEnd(10)} +${t.inserted} inserted, ~${t.updated} updated, -${t.deleted} deleted`)
  console.log(`${args['dry-run'] ? 'Would change' : run.committed ? 'Changed' : 'Rolled back'}: ${totalChanges(c)} rows`)
  line('tokens', c.tokens)
  line('airdrops', c.airdrops)
  line('txs', c.txs)
  line('recipients', c.recipients)
  printVerification(run.verification)
  writeReport({ counts: c, verification: run.verification, committed: run.committed })

  if (!run.verification.ok) {
    console.log('Verification failed: the transaction was rolled back')
    return 1
  }
  return 0
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
