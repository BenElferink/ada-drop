import type { BlacklistSettings } from '@/@types'

/** Looks one entry up (a wallet's stake key, an asset's ID); a falsy result or a throw means it can't be resolved. */
export type Lookup = (entry: string) => Promise<string | null | undefined>

export interface BlacklistLookups {
  stakeKey: Lookup
  tokenId: Lookup
}

/**
 * Resolves each entry with `lookup`, in order. An entry that can't be resolved stays as typed and sets `hasError`;
 * a resolved value already in the list is dropped; an empty entry stays empty.
 */
export const resolveEntries = async (entries: string[], lookup: Lookup) => {
  const values: string[] = []
  let hasError = false

  for (const entry of entries) {
    if (!entry) {
      values.push('')
      continue
    }

    try {
      const value = await lookup(entry)
      if (!value) throw new Error(`can't resolve: ${entry}`)
      if (!values.includes(value)) values.push(value)
    } catch (_) {
      hasError = true
      values.push(entry)
    }
  }

  return { values, hasError }
}

/**
 * The blacklist the snapshot runs with: wallets as stake keys and assets as asset IDs, resolved now rather than
 * by the inputs' debounced lookup, which may not have run yet (#117). Empty entries are left out.
 */
export const resolveBlacklist = async (data: BlacklistSettings, lookups: BlacklistLookups) => {
  const wallets = await resolveEntries(data.blacklistWallets.filter(Boolean), lookups.stakeKey)
  const tokens = await resolveEntries(data.blacklistTokens.filter(Boolean), lookups.tokenId)

  return {
    data: { ...data, blacklistWallets: wallets.values, blacklistTokens: tokens.values } satisfies BlacklistSettings,
    walletsError: wallets.hasError,
    tokensError: tokens.hasError,
  }
}
