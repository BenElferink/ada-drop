'use client'

import { useState } from 'react'
import { utils, writeFile } from 'xlsx'
import type { AirdropDetailResponse } from '@/@types'
import { getExplorerUrl } from '@/functions/getExplorerUrl'
import { Button, Skeleton } from '@/ui'
import { formatQuantity, shortKey, tickerLabel } from '../format'
import { exportName, exportRows } from './lib'
import { lookupHandles, useHandles, useRecipients } from './use-data'

/** Wallets of one airdrop, or of one of its txs. Mount with a `key` per airdrop + tx. */
export const Wallets = ({ airdrop, tx, onShowAll }: { airdrop: AirdropDetailResponse; tx: string; onShowAll: () => void }) => {
  const { items, hasMore, loading, error, loadMore } = useRecipients(airdrop.id, tx)
  const handles = useHandles(items.map((r) => r.stakeKey))
  const [exporting, setExporting] = useState(false)
  const { decimals } = airdrop.token

  const expected = tx ? airdrop.txs.find((t) => t.txHash === tx)?.recipientCount : airdrop.recipientCount

  const download = async (bookType: 'csv' | 'xlsx') => {
    setExporting(true)
    try {
      // Wait for the lookups still running, so the file has every known handle.
      const known = await lookupHandles(items.map((r) => r.stakeKey))
      const book = utils.book_new()
      utils.book_append_sheet(book, utils.aoa_to_sheet(exportRows(items, known, decimals)), 'Wallets')
      writeFile(book, `${exportName(tickerLabel(airdrop.token), airdrop.createdAt, tx)}.${bookType}`, { bookType })
    } finally {
      setExporting(false)
    }
  }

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
        <span className='text-2xs text-muted'>Export shown</span>
        {(['csv', 'xlsx'] as const).map((type) => (
          <Button key={type} size='sm' aria-label={`Export shown wallets as .${type}`} disabled={!items.length || exporting} onClick={() => download(type)}>
            .{type}
          </Button>
        ))}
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

      {loading && (
        <div role='status' aria-label='Loading wallets' className='flex flex-col gap-4 px-4! py-3!'>
          {Array.from({ length: items.length ? 2 : 6 }, (_, i) => (
            <Skeleton key={i} className='h-3 w-full' />
          ))}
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
      {!loading && !error && hasMore && (
        <div className='flex justify-center py-3!'>
          <Button size='sm' onClick={loadMore}>
            Load more
          </Button>
        </div>
      )}
    </section>
  )
}
