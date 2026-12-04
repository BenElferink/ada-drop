import type { Db } from '../types'
import type { SourceDoc } from './firestore-rest'
import { load, type LoadCounts } from './load'
import { transform, type MigrationPlan } from './transform'
import { verify, type Acceptable, type VerifyResult } from './verify'

export { decodeDocuments, listCollection, type FsDocument, type SourceDoc } from './firestore-rest'
export { totalChanges, type LoadCounts } from './load'
export { transform, type MigrationPlan, type MigrationReport } from './transform'
export { ACCEPTABLE, verify, type Acceptable, type VerifyResult } from './verify'

export interface MigrationRun {
  plan: MigrationPlan
  counts: LoadCounts
  verification: VerifyResult
  committed: boolean
}

class DryRunRollback extends Error {
  constructor(readonly run: Omit<MigrationRun, 'committed'>) {
    super('dry run: rolled back')
  }
}

/**
 * Loads the source into Postgres and verifies it, all in one transaction. A failed verification
 * rolls everything back, and so does a dry run (which still reports what it would have changed).
 */
export const runMigration = async (
  db: Db,
  docs: SourceDoc[],
  opts: { dryRun: boolean; accept?: readonly Acceptable[] },
): Promise<MigrationRun> => {
  const plan = transform(docs)
  try {
    const run = await db.transaction(async (tx) => {
      const counts = await load(tx as unknown as Db, plan)
      const verification = await verify(tx as unknown as Db, docs, plan.report, { accept: opts.accept })
      if (opts.dryRun || !verification.ok) throw new DryRunRollback({ plan, counts, verification })
      return { plan, counts, verification }
    })
    return { ...run, committed: true }
  } catch (error) {
    if (error instanceof DryRunRollback) return { ...error.run, committed: false }
    throw error
  }
}
