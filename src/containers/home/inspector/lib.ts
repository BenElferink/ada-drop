import type { AirdropRecipientItem, AirdropRecipientsResponse } from '@/@types'
import { formatQuantity } from '../format'

/** Base units → exact decimal string, no grouping or truncation (for exports). */
export const exactAmount = (qty: string, decimals: number): string => formatQuantity(qty, decimals, decimals).replace(/,/g, '')

/** Mean amount per wallet, computed on integers with two extra digits so small tokens don't round down to whole units. */
export const averageAmount = (totalQty: string, wallets: number, decimals: number): string => {
  if (wallets <= 0) return '—'
  return formatQuantity(((BigInt(totalQty) * BigInt(100)) / BigInt(wallets)).toString(), decimals + 2)
}

export interface UrlSelection {
  airdrop: string
  tx: string
}

export const readSelection = (search: string): UrlSelection => {
  const params = new URLSearchParams(search)
  const airdrop = params.get('airdrop') ?? ''
  return { airdrop, tx: airdrop ? (params.get('tx') ?? '') : '' }
}

/** The query string with the selection applied; other params are kept. Returns '' or '?…'. */
export const writeSelection = (search: string, { airdrop, tx }: UrlSelection): string => {
  const params = new URLSearchParams(search)
  if (airdrop) params.set('airdrop', airdrop)
  else params.delete('airdrop')
  if (airdrop && tx) params.set('tx', tx)
  else params.delete('tx')
  const query = params.toString()
  return query ? `?${query}` : ''
}

/**
 * Every wallet of an airdrop, following the cursor to the last page, in the order served (biggest first).
 * Throws rather than return fewer than `expected`, so no partial file is written.
 */
export const fetchAllRecipients = async (
  fetchPage: (cursor?: string) => Promise<AirdropRecipientsResponse>,
  expected: number,
): Promise<AirdropRecipientItem[]> => {
  const items: AirdropRecipientItem[] = []
  let cursor: string | undefined
  do {
    const page = await fetchPage(cursor)
    items.push(...page.items)
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  if (items.length < expected) throw new Error(`Got ${items.length} of ${expected} wallets. Try again in a minute.`)
  return items
}

/** Header row plus one row per wallet. Amounts stay text, so no precision is lost. */
export const exportRows = (items: AirdropRecipientItem[], handles: ReadonlyMap<string, string>, decimals: number): string[][] => [
  ['Stake key', 'Handle', 'Amount', 'Transaction'],
  ...items.map((r) => [r.stakeKey, handles.get(r.stakeKey) ?? '', exactAmount(r.qty, decimals), r.txHash]),
]

export const exportName = (ticker: string, createdAt: string): string =>
  ['ada-drop', ticker.replace(/[^\w-]+/g, '') || 'token', createdAt.slice(0, 10)].join('_')
