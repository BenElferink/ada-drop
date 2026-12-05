'use client'

import type { AirdropListItem } from '@/@types'
import { ADA } from '@/constants/common'
import { formatIpfsReference } from '@/functions/formatIpfsReference'
import { Badge, Skeleton, TokenMark, cn } from '@/ui'
import { dateLabel, formatQuantity, shortKey, tickerLabel } from './format'
import { findKnownWallet } from './known-wallet'
import { KnownWalletMark } from './known-wallet-mark'

// One grid for header, rows and skeletons. A narrow table (phones, or beside the inspector) stacks each row into two lines instead.
const COLS = '@lg:grid @lg:grid-cols-[96px_minmax(0,1.4fr)_minmax(0,1fr)_72px_44px] @lg:items-center @lg:gap-3'

const MARK_COLORS = ['#B45309', '#6D28D9', '#BE185D', '#0F766E', '#4D7C0F', '#9F1239']
const markColor = (id: string) => MARK_COLORS[[...id].reduce((sum, c) => sum + c.charCodeAt(0), 0) % MARK_COLORS.length]

export const Mark = ({ token }: { token: AirdropListItem['token'] }) => {
  if (token.id === 'lovelace') return <TokenMark label={ADA.SYMBOL} />
  return <TokenMark label={tickerLabel(token)} color={markColor(token.id)} src={formatIpfsReference(token.thumb).url || undefined} />
}

export const TableHead = () => (
  <div aria-hidden='true' className={cn('hidden border-b border-line px-5 py-2 text-2xs tracking-wider text-muted uppercase', COLS)}>
    <span>Date</span>
    <span>Amount</span>
    <span>Sent by</span>
    <span className='text-right'>Wallets</span>
    <span className='text-right'>Txs</span>
  </div>
)

export const TableSkeleton = ({ rows = 12 }: { rows?: number }) => (
  <div role='status' aria-label='Loading airdrops'>
    {Array.from({ length: rows }, (_, i) => (
      <div key={i} className={cn('flex h-[58px] flex-col justify-center gap-2 border-b border-line px-4 @lg:h-11 @lg:px-5', COLS)}>
        <Skeleton className='h-3 w-20 @max-lg:hidden' />
        <span className='flex items-center gap-2'>
          <Skeleton className='size-5 shrink-0 rounded-full' />
          <Skeleton className='h-3 w-32' />
        </span>
        <Skeleton className='h-3 w-32 @max-lg:hidden' />
        <Skeleton className='h-3 w-8 justify-self-end @max-lg:hidden' />
        <Skeleton className='h-3 w-5 justify-self-end @max-lg:hidden' />
        <Skeleton className='h-2.5 w-44 @lg:hidden' />
      </div>
    ))}
  </div>
)

export const AirdropRow = ({
  airdrop,
  handle,
  mine,
  selected,
  onOpen,
}: {
  airdrop: AirdropListItem
  /** The creator's $handle; '' or undefined shows the short stake key. */
  handle?: string
  mine: boolean
  selected: boolean
  onOpen: () => void
}) => {
  const { token, createdAt, totalQty, creatorStakeKey, recipientCount, txCount, legacy } = airdrop
  // Legacy airdrops (copied from Firestore) recorded only their total: their counts are unknown.
  const count = (n: number) => (legacy ? '—' : n.toLocaleString('en-US'))
  const unknown = legacy ? 'Not recorded' : undefined
  const sender = handle || shortKey(creatorStakeKey)
  const known = !!findKnownWallet(creatorStakeKey)

  const amount = (
    <span className='flex min-w-0 items-center gap-2'>
      <Mark token={token} />
      <span className='font-mono font-medium whitespace-nowrap'>{formatQuantity(totalQty, token.decimals)}</span>
      <span className='truncate text-muted'>{tickerLabel(token)}</span>
      {mine && <Badge tone='accent'>you</Badge>}
    </span>
  )

  const row = (
    <button
      type='button'
      data-airdrop-row={airdrop.id}
      aria-current={selected || undefined}
      onClick={onOpen}
      className={cn(
        'block w-full border-b! border-line px-4 py-2 text-left transition-colors focus-visible:-outline-offset-2! @lg:h-11 @lg:px-5 @lg:py-0',
        selected ? 'bg-sel shadow-[inset_2px_0_0_var(--c-accent)]' : 'hover:bg-hover',
        COLS
      )}
    >
      <span className='font-mono text-xs text-muted @max-lg:hidden'>{dateLabel(createdAt)}</span>
      {amount}
      <span title={creatorStakeKey} className={cn('truncate font-mono text-xs text-muted @max-lg:hidden', known && 'pl-[22px]')}>
        {sender}
      </span>
      <span title={unknown} className='text-right font-mono @max-lg:hidden'>
        {count(recipientCount)}
      </span>
      <span title={unknown} className='text-right font-mono text-muted @max-lg:hidden'>
        {count(txCount)}
      </span>

      <span className='mt-1 flex justify-between gap-3 font-mono text-2xs text-muted @lg:hidden'>
        <span className={cn('truncate', known && 'pl-[22px]')}>
          {dateLabel(createdAt)} · {sender}
        </span>
        <span className='whitespace-nowrap'>
          {count(recipientCount)} w · {count(txCount)} tx
        </span>
      </span>
    </button>
  )
  if (!known) return row

  // The row is a button, which can't hold another: the mark lies over it, on the same grid, in the space the sender leaves.
  return (
    <div className='relative'>
      {row}
      <div className={cn('pointer-events-none absolute inset-0 flex items-end px-4 pb-2 @lg:px-5 @lg:pb-0', COLS)}>
        <span className='flex @lg:col-start-3'>
          <KnownWalletMark stakeKey={creatorStakeKey} side='right' />
        </span>
      </div>
    </div>
  )
}
