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

/**
 * A snapshot pages through holders one request at a time; one scan per token serves all its pages.
 * A scan stays usable 10 minutes after its last page read, and never longer than 30 minutes after it
 * started, so a later snapshot doesn't reuse an old holder list.
 */
const CACHE_IDLE_MS = 10 * 60 * 1000
const CACHE_MAX_AGE_MS = 30 * 60 * 1000
/**
 * Least recently read lists go first. A token-by-token snapshot touches every token once, so with
 * eviction by insertion order it pushed out a big token that another snapshot was still paging
 * through, forcing a full rescan per page. Holder lists are compact once summed.
 */
const CACHE_MAX_TOKENS = 32

const cache = new Map<TokenId, { scannedAt: number; expiresAt: number; holders: Promise<AssetHolder[]> }>()

/** All holders of a token from Kupo, cached per instance for a few minutes. `cached` says whether this call reused a scan. */
export const getAssetHolders = async (tokenId: TokenId, now: number = Date.now()): Promise<{ holders: AssetHolder[]; cached: boolean }> => {
  const asset = kupoAsset(tokenId)
  if (!asset) throw new Error(`Kupo can't match token ${tokenId}`)

  const hit = cache.get(tokenId)
  if (hit && hit.expiresAt > now) {
    // Keep a scan alive while a snapshot is still paging through it, up to its maximum age
    hit.expiresAt = Math.min(now + CACHE_IDLE_MS, hit.scannedAt + CACHE_MAX_AGE_MS)
    cache.delete(tokenId) // most recently read goes last, so eviction drops the least recently read
    cache.set(tokenId, hit)
    return { holders: await hit.holders, cached: true }
  }

  const holders = fetchUnspentMatches(asset.pattern).then((matches) => aggregateAssetHolders(matches, asset.key))
  cache.delete(tokenId)
  cache.set(tokenId, { scannedAt: now, expiresAt: now + CACHE_IDLE_MS, holders })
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
