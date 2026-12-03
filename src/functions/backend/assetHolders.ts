import { fetchUnspentMatches, type KupoMatch } from '@/utils/kupo'
import type { TokenId } from '@/@types'

export interface AssetHolder {
  address: string
  /** Total of the asset across the address's unspent outputs, as a decimal string. */
  quantity: string
}

/**
 * Sums an asset per address and orders addresses the way the Blockfrost-compatible API (Dolos) does
 * for `/assets/{asset}/addresses`: by each address's earliest unspent output holding the asset,
 * compared as (slot, output index); ties by address. The snapshot pays a holder at the first of its
 * addresses in this order, so keeping it keeps payout addresses unchanged.
 */
export const aggregateAssetHolders = (matches: KupoMatch[], assetKey: string): AssetHolder[] => {
  const byAddress = new Map<string, { quantity: bigint; slot: number; outputIndex: number }>()

  for (const match of matches) {
    const amount = match.value.assets?.[assetKey]
    if (amount == null) continue

    const quantity = BigInt(amount)
    const slot = match.created_at.slot_no
    const outputIndex = match.output_index
    const entry = byAddress.get(match.address)

    if (!entry) {
      byAddress.set(match.address, { quantity, slot, outputIndex })
      continue
    }

    entry.quantity += quantity
    if (slot < entry.slot || (slot === entry.slot && outputIndex < entry.outputIndex)) {
      entry.slot = slot
      entry.outputIndex = outputIndex
    }
  }

  return [...byAddress.entries()]
    .sort(([addrA, a], [addrB, b]) => a.slot - b.slot || a.outputIndex - b.outputIndex || (addrA < addrB ? -1 : addrA > addrB ? 1 : 0))
    .map(([address, { quantity }]) => ({ address, quantity: quantity.toString() }))
}

/** Kupo pattern and value key of a token id (policy id + hex asset name). Null when Kupo can't match it. */
export const kupoAsset = (tokenId: TokenId): { pattern: string; key: string } | null => {
  if (!/^[0-9a-f]{56}([0-9a-f]{2}){1,32}$/i.test(tokenId)) return null // also rules out empty asset names
  const policyId = tokenId.slice(0, 56).toLowerCase()
  const assetName = tokenId.slice(56).toLowerCase()
  return { pattern: `${policyId}.${assetName}`, key: `${policyId}.${assetName}` }
}

/** A snapshot pages through holders one request at a time; one scan per token serves all its pages (10 minutes after the last page read). */
const CACHE_TTL_MS = 10 * 60 * 1000
const CACHE_MAX_TOKENS = 8

const cache = new Map<TokenId, { expiresAt: number; holders: Promise<AssetHolder[]> }>()

/** All holders of a token from Kupo, cached per instance for a few minutes. `cached` says whether this call reused a scan. */
export const getAssetHolders = async (tokenId: TokenId, now: number = Date.now()): Promise<{ holders: AssetHolder[]; cached: boolean }> => {
  const asset = kupoAsset(tokenId)
  if (!asset) throw new Error(`Kupo can't match token ${tokenId}`)

  const hit = cache.get(tokenId)
  if (hit && hit.expiresAt > now) {
    // Keep a scan alive while a snapshot is still paging through it, so its pages come from one scan
    hit.expiresAt = now + CACHE_TTL_MS
    return { holders: await hit.holders, cached: true }
  }

  const holders = fetchUnspentMatches(asset.pattern).then((matches) => aggregateAssetHolders(matches, asset.key))
  cache.delete(tokenId)
  cache.set(tokenId, { expiresAt: now + CACHE_TTL_MS, holders })
  while (cache.size > CACHE_MAX_TOKENS) cache.delete(cache.keys().next().value as TokenId)

  try {
    return { holders: await holders, cached: false }
  } catch (error) {
    if (cache.get(tokenId)?.holders === holders) cache.delete(tokenId)
    throw error
  }
}

/** For tests. */
export const clearAssetHoldersCache = () => cache.clear()
