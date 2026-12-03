import { streamUnspentMatches, type KupoMatch } from '@/utils/kupo'
import { formatTokenAmountFromChain } from '@/functions/formatTokenAmount'
import { isCip68ReferenceToken } from '@/functions/isCip68ReferenceToken'
import { decodeShelleyAddress, type DecodedShelleyAddress } from './decodeShelleyAddress'
import type { PolicyHolder, PolicyHoldersExcluded, PolicyId, TokenId } from '@/@types'

/** What one Kupo scan of a policy holds: every token and, per address, how much of each it holds. */
export interface PolicyHoldings {
  /** Tokens held right now (index → id and summed supply); the empty asset name is left out. */
  tokens: { id: TokenId; supply: bigint }[]
  /** Address → its earliest unspent output holding the policy (slot, output index) and its amount per token index. */
  addresses: Map<string, { slot: number; outputIndex: number; holdings: Map<number, bigint> }>
  outputs: number
}

/** Folds one Kupo match into the holdings. Exported for tests. */
export const addMatch = (holdings: PolicyHoldings, tokenIndex: Map<TokenId, number>, policyId: PolicyId, match: KupoMatch) => {
  const prefix = `${policyId}.`
  let entry = holdings.addresses.get(match.address)

  for (const [key, amount] of Object.entries(match.value.assets || {})) {
    // `{policy}.{name}`; a bare `{policy}` key is the empty asset name, which snapshots always skipped
    if (!key.startsWith(prefix) || key.length === prefix.length) continue

    const tokenId = policyId + key.slice(prefix.length)
    // CIP-68 reference tokens carry metadata, not a share of the token
    if (isCip68ReferenceToken(tokenId)) continue
    const quantity = BigInt(amount)
    let index = tokenIndex.get(tokenId)
    if (index === undefined) {
      index = holdings.tokens.length
      tokenIndex.set(tokenId, index)
      holdings.tokens.push({ id: tokenId, supply: 0n })
    }
    holdings.tokens[index].supply += quantity

    const slot = match.created_at.slot_no
    const outputIndex = match.output_index
    if (!entry) {
      entry = { slot, outputIndex, holdings: new Map() }
      holdings.addresses.set(match.address, entry)
    } else if (slot < entry.slot || (slot === entry.slot && outputIndex < entry.outputIndex)) {
      entry.slot = slot
      entry.outputIndex = outputIndex
    }
    entry.holdings.set(index, (entry.holdings.get(index) || 0n) + quantity)
  }
}

/** One Kupo `{policy}.*` scan, streamed and folded into per-address holdings. */
export const scanPolicyHoldings = async (policyId: PolicyId): Promise<PolicyHoldings> => {
  const holdings: PolicyHoldings = { tokens: [], addresses: new Map(), outputs: 0 }
  const tokenIndex = new Map<TokenId, number>()
  holdings.outputs = await streamUnspentMatches(`${policyId}.*`, (match) => addMatch(holdings, tokenIndex, policyId, match))
  return holdings
}

/** A snapshot pages through holders one request at a time; one scan per policy serves all its pages. */
const CACHE_IDLE_MS = 10 * 60 * 1000
const CACHE_MAX_AGE_MS = 30 * 60 * 1000
/** Least recently read policies go first (see the token-holder cache). */
const CACHE_MAX_POLICIES = 3

const cache = new Map<PolicyId, { scannedAt: number; expiresAt: number; holdings: Promise<PolicyHoldings> }>()

/** Holdings of a policy from Kupo, cached per instance (10 minutes after the last read, at most 30 after the scan). */
export const getPolicyHoldings = async (
  policyId: PolicyId,
  scan: (policyId: PolicyId) => Promise<PolicyHoldings> = scanPolicyHoldings,
  now: number = Date.now()
): Promise<{ holdings: PolicyHoldings; cached: boolean }> => {
  const hit = cache.get(policyId)
  if (hit && hit.expiresAt > now) {
    hit.expiresAt = Math.min(now + CACHE_IDLE_MS, hit.scannedAt + CACHE_MAX_AGE_MS)
    cache.delete(policyId)
    cache.set(policyId, hit)
    return { holdings: await hit.holdings, cached: true }
  }

  const holdings = scan(policyId)
  cache.delete(policyId)
  cache.set(policyId, { scannedAt: now, expiresAt: now + CACHE_IDLE_MS, holdings })
  while (cache.size > CACHE_MAX_POLICIES) cache.delete(cache.keys().next().value as PolicyId)

  try {
    return { holdings: await holdings, cached: false }
  } catch (error) {
    if (cache.get(policyId)?.holdings === holdings) cache.delete(policyId)
    throw error
  }
}

/** For tests. */
export const clearPolicyHoldingsCache = () => cache.clear()

export interface SummarizeOptions {
  /** Tokens left out of the snapshot (the airdrop's token blacklist). */
  excludeTokens: Set<TokenId>
  /** Decimals of each fungible token (supply > 1), as the token route reports them. */
  decimals: Map<TokenId, number>
  /** Stake key and script flag of addresses that can't be decoded locally (pointer addresses). */
  lookupAddress: (address: string) => Promise<DecodedShelleyAddress>
}

export interface PolicyHoldersSummary {
  holders: PolicyHolder[]
  tokenCount: number
  fungibleTokenCount: number
  excluded: PolicyHoldersExcluded
}

/**
 * Per stake key, what the per-token snapshot would add up, using the same rules:
 * - only Shelley (`addr1`) addresses with a stake key and a key payment credential count;
 * - each (address, token) amount is floored to whole tokens on its own (formatTokenAmountFromChain);
 * - an NFT (supply 1) counts once; fungible amounts are kept apart because whale options count NFTs only;
 * - stake keys whose amounts floor to 0 are kept: they still fix that stake key's payout address.
 * Payout address: the stake key's address with the earliest unspent output holding the policy (slot,
 * then output index). The per-token snapshot used the first token in policy order, which a scan can't
 * know; both are addresses of the same stake key and differ only for stake keys with several addresses.
 */
export const summarizePolicyHolders = async (holdings: PolicyHoldings, options: SummarizeOptions): Promise<PolicyHoldersSummary> => {
  const excluded: PolicyHoldersExcluded = { scriptAddresses: 0, noStakeKey: 0, notShelley: 0, excludedTokens: 0 }
  const included = holdings.tokens.map((token) => !options.excludeTokens.has(token.id))
  const fungible = holdings.tokens.map((token) => token.supply > 1n)

  const addresses = [...holdings.addresses.entries()].sort(
    ([addrA, a], [addrB, b]) => a.slot - b.slot || a.outputIndex - b.outputIndex || (addrA < addrB ? -1 : addrA > addrB ? 1 : 0)
  )

  const byStakeKey = new Map<string, PolicyHolder>()

  for (const [address, { holdings: amounts }] of addresses) {
    let nfts = 0
    let fungibleAmount = 0
    let tokens = 0

    for (const [index, quantity] of amounts) {
      if (!included[index]) {
        excluded.excludedTokens += 1
        continue
      }
      tokens += 1
      if (fungible[index]) {
        fungibleAmount += formatTokenAmountFromChain(quantity.toString(), options.decimals.get(holdings.tokens[index].id) ?? 0)
      } else {
        nfts += 1
      }
    }
    if (!tokens) continue

    if (!address.startsWith('addr1')) {
      excluded.notShelley += tokens
      continue
    }

    const { stakeAddress, isScript } = decodeShelleyAddress(address) || (await options.lookupAddress(address))
    if (isScript) {
      excluded.scriptAddresses += tokens
      continue
    }
    if (!stakeAddress) {
      excluded.noStakeKey += tokens
      continue
    }

    const holder = byStakeKey.get(stakeAddress)
    if (holder) {
      holder.nfts += nfts
      holder.fungibleAmount += fungibleAmount
    } else {
      byStakeKey.set(stakeAddress, { stakeKey: stakeAddress, address, nfts, fungibleAmount })
    }
  }

  return {
    holders: [...byStakeKey.values()],
    tokenCount: included.filter(Boolean).length,
    fungibleTokenCount: holdings.tokens.filter((_, i) => included[i] && fungible[i]).length,
    excluded,
  }
}

/**
 * The holders after stake key `after`, in stake-key order, at most `size` of them; `next` is the
 * `after` of the following page (null on the last). The pages of one snapshot may come from different
 * scans (another server instance, or a rescan once the cache expires). Numbered pages would then shift
 * by every holder that came or went, repeating one holder (paid twice) or skipping another; pages by
 * stake key list each stake key once.
 */
export const pageByStakeKey = (holders: PolicyHolder[], after: string | undefined, size: number): { holders: PolicyHolder[]; next: string | null } => {
  const sorted = [...holders].sort((a, b) => (a.stakeKey < b.stakeKey ? -1 : a.stakeKey > b.stakeKey ? 1 : 0))
  const start = after === undefined ? 0 : sorted.findIndex(({ stakeKey }) => stakeKey > after)
  if (start === -1) return { holders: [], next: null }

  const page = sorted.slice(start, start + size)
  return { holders: page, next: start + size < sorted.length ? page[page.length - 1].stakeKey : null }
}
