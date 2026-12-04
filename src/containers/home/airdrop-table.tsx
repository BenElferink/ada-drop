'use client'

import type { AirdropListItem } from '@/@types'
import { ADA } from '@/constants/common'
import { formatIpfsReference } from '@/functions/formatIpfsReference'
import { Badge, Skeleton, TokenMark, cn } from '@/ui'
import { dateLabel, formatQuantity, methodLabel, shortKey, tickerLabel } from './format'

// One grid for header, rows and skeletons. Phones stack each row into two lines instead.
const COLS = 'md:grid md:grid-cols-[96px_minmax(0,1.4fr)_92px_minmax(0,1fr)_72px_44px] md:items-center md:gap-3'

const MARK_COLORS = ['#B45309', '#6D28D9', '#BE185D', '#0F766E', '#4D7C0F', '#9F1239']
const markColor = (id: string) => MARK_COLORS[[...id].reduce((sum, c) => sum + c.charCodeAt(0), 0) % MARK_COLORS.length]

const Mark = ({ token }: { token: AirdropListItem['token'] }) => {
  if (token.id === 'lovelace') return <TokenMark label={ADA.SYMBOL} />
  return <TokenMark label={tickerLabel(token)} color={markColor(token.id)} src={formatIpfsReference(token.thumb).url || undefined} />
}

export const TableHead = () => (
  <div aria-hidden='true' className={cn('hidden border-b border-line px-5 py-2 text-2xs tracking-wider text-muted uppercase', COLS)}>
    <span>Date</span>
    <span>Amount</span>
    <span>Method</span>
    <span>Sent by</span>
    <span className='text-right'>Wallets</span>
    <span className='text-right'>Txs</span>
  </div>
)

export const TableSkeleton = ({ rows = 12 }: { rows?: number }) => (
  <div role='status' aria-label='Loading airdrops'>
    {Array.from({ length: rows }, (_, i) => (
      <div key={i} className={cn('flex h-[58px] flex-col justify-center gap-2 border-b border-line px-4 md:h-11 md:px-5', COLS)}>
        <Skeleton className='h-3 w-20' />
        <Skeleton className='h-3 w-40' />
        <Skeleton className='h-3 w-14 max-md:hidden' />
        <Skeleton className='h-3 w-32 max-md:hidden' />
        <Skeleton className='h-3 w-8 justify-self-end max-md:hidden' />
        <Skeleton className='h-3 w-5 justify-self-end max-md:hidden' />
      </div>
    ))}
  </div>
)

export const AirdropRow = ({
  airdrop,
  mine,
  selected,
  onOpen,
}: {
  airdrop: AirdropListItem
  mine: boolean
  selected: boolean
  onOpen: () => void
}) => {
  const { token, createdAt, totalQty, method, creatorStakeKey, recipientCount, txCount } = airdrop

  const amount = (
    <span className='flex min-w-0 items-center gap-2'>
      <Mark token={token} />
      <span className='font-mono font-medium whitespace-nowrap'>{formatQuantity(totalQty, token.decimals)}</span>
      <span className='truncate text-muted'>{tickerLabel(token)}</span>
      {mine && <Badge tone='accent'>you</Badge>}
    </span>
  )

  return (
    <button
      type='button'
      data-airdrop-row={airdrop.id}
      aria-current={selected || undefined}
      onClick={onOpen}
      className={cn(
        'block w-full border-b! border-line px-4 py-2 text-left transition-colors focus-visible:-outline-offset-2! md:h-11 md:px-5 md:py-0',
        selected ? 'bg-sel shadow-[inset_2px_0_0_var(--c-accent)]' : 'hover:bg-hover',
        COLS
      )}
    >
      <span className='font-mono text-xs text-muted max-md:hidden'>{dateLabel(createdAt)}</span>
      {amount}
      <span className='truncate text-xs text-muted max-md:hidden'>{methodLabel(method)}</span>
      <span title={creatorStakeKey} className='truncate font-mono text-xs text-muted max-md:hidden'>
        {shortKey(creatorStakeKey)}
      </span>
      <span className='text-right font-mono max-md:hidden'>{recipientCount.toLocaleString('en-US')}</span>
      <span className='text-right font-mono text-muted max-md:hidden'>{txCount.toLocaleString('en-US')}</span>

      <span className='mt-1 flex justify-between gap-3 font-mono text-2xs text-muted md:hidden'>
        <span>
          {dateLabel(createdAt)} · {shortKey(creatorStakeKey)}
        </span>
        <span className='whitespace-nowrap'>
          {recipientCount.toLocaleString('en-US')} w · {txCount.toLocaleString('en-US')} tx
        </span>
      </span>
    </button>
  )
}
