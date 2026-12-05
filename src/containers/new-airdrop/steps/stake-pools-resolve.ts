import type { DelegatorSettings, PoolId, PoolInfo } from '@/@types'

/** Looks one typed pool up; a missing `poolId` or a throw means it can't be resolved. */
export type PoolLookup = (entry: string) => Promise<PoolInfo>

/**
 * Turns each typed pool into its `pool1…` ID, in order. A pool already in the list is dropped; an entry that can't be
 * resolved stays as typed and sets `hasError`; an empty entry stays empty. `infos` (ticker per pool) is for display.
 */
export const resolvePools = async (pools: string[], lookup: PoolLookup) => {
  const poolIds: PoolId[] = []
  const infos: PoolInfo[] = []
  let hasError = false

  for (const str of pools) {
    if (!str) {
      poolIds.push('')
      continue
    }

    try {
      const info = await lookup(str)
      const { poolId } = info
      if (!poolId) throw new Error(`no pool ID for: ${str}`)

      if (!poolIds.includes(poolId)) {
        poolIds.push(poolId)
        infos.push(info)
      }
    } catch (_) {
      hasError = true
      poolIds.push(str)
    }
  }

  return { poolIds, infos, hasError }
}

/**
 * The pools the snapshot runs with: each one as its pool ID, once, resolved now rather than by the input's debounced
 * lookup, which may not have run yet (#123). Empty entries are left out.
 */
export const resolveStakePools = async (data: DelegatorSettings, lookup: PoolLookup) => {
  const { poolIds, infos, hasError } = await resolvePools(data.stakePools.filter(Boolean), lookup)

  return { data: { ...data, stakePools: poolIds } satisfies DelegatorSettings, infos, hasError }
}
