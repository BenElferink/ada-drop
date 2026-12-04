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
//   --allow-remote    required when DATABASE_URL is not on localhost (e.g. Neon)
//
// Env: DATABASE_URL; NEXT_PUBLIC_FIREBASE_PROJECT_ID and NEXT_PUBLIC_FIREBASE_API_KEY unless --from.
// .env.local and .env are loaded when present (variables already set win).
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { getDb, isLocalUrl } from '../src/db/client'
import {
  decodeDocuments,
  listCollection,
  runMigration,
  totalChanges,
  transform,
  verify,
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
    'allow-remote': { type: 'boolean', default: false },
  },
})

for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file)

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
  console.log(`Migrate:  ${r.migrated.airdrops} airdrops, ${r.migrated.txs} txs, ${r.migrated.recipients} recipients, ${r.migrated.tokens} tokens`)
  console.log(`Skipped:  ${r.skipped.length} airdrops (${bySkip.join(', ') || 'none'})`)
  for (const s of r.skipped.filter((x) => x.reason === 'invalid' || x.reason === 'duplicate')) console.log(`  ${s.id} ${s.reason}: ${s.detail}`)
  console.log(`Merged:   ${r.merged.length} duplicate (tx, stake key) entries summed (${r.merged.filter((m) => !m.sameQty).length} with differing quantities)`)
  console.log(`Dropped:  ${r.sharedTxs.length} txs already recorded by an earlier airdrop`)
  for (const s of r.sharedTxs) console.log(`  ${s.txHash} kept in ${s.keptIn}, dropped from ${s.droppedFrom} (${s.sameAsKept ? 'identical recipients' : 'DIFFERENT recipients'})`)
  if (r.decimalsConflicts.length) console.log(`Decimals: ${r.decimalsConflicts.map((c) => `${c.tokenId} ${c.decimals.join('/')}`).join('; ')}`)
  console.log(`Info:     ${r.recordedTotalGaps.length} migrated airdrops record a tokenAmount.onChain that differs from their recipients' sum (total_qty uses the sum)`)
}

const printVerification = (v: VerifyResult) => {
  console.log(`Verify:   ${v.ok ? 'OK' : `${v.diffs.length} DIFFS`} (checked ${v.checked.airdrops} airdrops, ${v.checked.txs} txs, ${v.checked.recipients} recipients)`)
  for (const d of v.diffs.slice(0, 50)) console.log(`  ${d}`)
  if (v.diffs.length > 50) console.log(`  … ${v.diffs.length - 50} more (see --report)`)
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
    const verification = await verify(db, docs, plan.report)
    printVerification(verification)
    writeReport({ verification })
    return verification.ok ? 0 : 1
  }

  const run = await runMigration(db, docs, { dryRun: args['dry-run'] })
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
