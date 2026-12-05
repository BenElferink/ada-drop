import 'server-only'
import { eq } from 'drizzle-orm'
import { tokens } from '@/db/schema'
import type { Db } from '@/db/types'
import { airdropTokenRow } from './airdropTokenRow'

/**
 * Refreshes every `tokens` row from the chain. A value the lookup came back without keeps the stored
 * one (so a metadata outage can't blank a name or turn decimals into 0), and a token that fails
 * doesn't stop the others.
 */
export const syncTokens = async (db: Db) => {
  const rows = await db.select().from(tokens)
  let updated = 0
  const failed: string[] = []

  for (const row of rows) {
    try {
      const fresh = await airdropTokenRow(row.tokenId)

      await db
        .update(tokens)
        .set({
          name: fresh.name === row.tokenId ? row.name : fresh.name,
          ticker: fresh.ticker || row.ticker,
          decimals: fresh.decimals || row.decimals,
          thumb: fresh.thumb || row.thumb,
          updatedAt: new Date(),
        })
        .where(eq(tokens.tokenId, row.tokenId))
      updated++
    } catch (error) {
      console.error(`sync-tokens: ${row.tokenId}`, error)
      failed.push(row.tokenId)
    }
  }

  return { updated, failed }
}
