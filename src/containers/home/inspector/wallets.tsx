'use client'

import { useEffect, useRef, useState } from 'react'
import type { AirdropDetailResponse } from '@/@types'
import { getExplorerUrl } from '@/functions/getExplorerUrl'
import { Button, Skeleton } from '@/ui'
import { formatQuantity, shortKey, tickerLabel } from '../format'
import { exportName, exportRows } from './lib'
import { knownHandles, loadAllRecipients, useHandles, useRecipients } from './use-data'

/** Placeholder rows, the height of a wallet row. */
export const WalletRowsSkeleton = ({ rows }: { rows: number }) => (
  <div>
    {Array.from({ length: rows }, (_, i) => (
      <div key={i} className='flex h-9 items-center justify-between gap-3 border-b! border-line px-4!'>
        <Skeleton className='h-3 w-40' />
        <Skeleton className='h-3 w-16' />
      </div>
    ))}
  </div>
)

type BookType = 'csv' | 'xlsx'

/**
 * Downloads every wallet of the airdrop. Held above the wallet list, so picking a tx keeps the busy state;
 * closing or switching the airdrop cancels it.
 */
export const useExportAll = (airdrop?: AirdropDetailResponse) => {
  const [exporting, setExporting] = useState<'' | BookType>('')
  const [error, setError] = useState('')
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => () => abortRef.current?.abort(), [])

  const download = async (bookType: BookType) => {
    if (!airdrop) return
    const abort = new AbortController()
    abortRef.current = abort
    setExporting(bookType)
    setError('')
    try {
      // xlsx is only needed here: its own chunk, not the first load
      const [items, { utils, writeFile }] = await Promise.all([loadAllRecipients(airdrop.id, airdrop.recipientCount, abort.signal), import('xlsx')])
      const book = utils.book_new()
      utils.book_append_sheet(book, utils.aoa_to_sheet(exportRows(items, knownHandles(), airdrop.token.decimals)), 'Wallets')
      writeFile(book, `${exportName(tickerLabel(airdrop.token), airdrop.createdAt)}.${bookType}`, { bookType })
    } catch (e) {
      if (!abort.signal.aborted) setError(`Export failed. ${(e as Error).message}`)
    } finally {
      setExporting('')
    }
  }

  return { exporting, error, download }
}

/** Wallets of one airdrop, or of one of its txs. Mount with a `key` per airdrop + tx. */
export const Wallets = ({
  airdrop,
  tx,
  exportAll: { exporting, error: exportError, download },
  onShowAll,
}: {
  airdrop: AirdropDetailResponse
  tx: string
  exportAll: ReturnType<typeof useExportAll>
  onShowAll: () => void
}) => {
  const { items, hasMore, loading, error, loadMore } = useRecipients(airdrop.id, tx)
  const handles = useHandles(items.map((r) => r.stakeKey))
  const { decimals } = airdrop.token

  const expected = tx ? airdrop.txs.find((t) => t.txHash === tx)?.recipientCount : airdrop.recipientCount

  return (
    <section aria-label='Wallets'>
      <div className='sticky top-0 flex flex-wrap items-center gap-2 border-b! border-line bg-surface px-4! py-2!'>
        <h3 className='text-2xs tracking-wider text-muted uppercase'>Wallets</h3>
        <span className='font-mono text-2xs text-muted' aria-live='polite'>
          {items.length}
          {expected !== undefined && ` of ${expected.toLocaleString('en-US')}`}
        </span>
        {tx && (
          <Button size='sm' variant='ghost' onClick={onShowAll}>
            All txs
          </Button>
        )}
        <span className='flex-1' />
        <span className='text-2xs text-muted'>Export all</span>
        {(['csv', 'xlsx'] as const).map((type) => (
          <Button key={type} size='sm' aria-label={`Export all wallets as .${type}`} loading={exporting === type && 'overlay'} disabled={!airdrop.recipientCount || !!exporting} onClick={() => download(type)}>
            .{type}
          </Button>
        ))}
        {exportError && (
          <p role='alert' className='w-full text-xs text-danger'>
            {exportError}
          </p>
        )}
      </div>

      <ul>
        {items.map((r) => (
          <li key={`${r.txHash}:${r.stakeKey}`} className='flex h-9 items-center gap-3 border-b! border-line px-4!'>
            <a
              href={getExplorerUrl('stakeKey', r.stakeKey)}
              target='_blank'
              rel='noopener noreferrer'
              title={r.stakeKey}
              className='min-w-0 flex-1 truncate font-mono text-xs hover:text-accent'
            >
              {handles.get(r.stakeKey) || shortKey(r.stakeKey)}
            </a>
            <span className='font-mono text-xs whitespace-nowrap'>{formatQuantity(r.qty, decimals)}</span>
          </li>
        ))}
      </ul>

      {loading && !items.length && (
        <div role='status' aria-label='Loading wallets'>
          <WalletRowsSkeleton rows={6} />
        </div>
      )}
      {error && (
        <div role='alert' className='flex items-center justify-center gap-3 px-4! py-3! text-xs text-danger'>
          {error}
          <Button size='sm' onClick={loadMore}>
            Try again
          </Button>
        </div>
      )}
      {!loading && !error && !items.length && <p className='px-4! py-6! text-center text-muted'>No wallets.</p>}
      {!error && hasMore && (!loading || !!items.length) && (
        <div className='flex justify-center py-3!'>
          <Button size='sm' loading={loading && 'overlay'} onClick={loadMore}>
            Load more
          </Button>
        </div>
      )}
    </section>
  )
}
