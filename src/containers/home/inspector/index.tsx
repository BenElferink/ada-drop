'use client'

import { useEffect, useSyncExternalStore } from 'react'
import type { AirdropDetailResponse, AirdropListItem } from '@/@types'
import { getExplorerUrl } from '@/functions/getExplorerUrl'
import { Button, Callout, CloseIcon, Drawer, IconButton, NeonTail, Skeleton, Stat, cn } from '@/ui'
import { Mark } from '../airdrop-table'
import { dateLabel, formatQuantity, methodLabel, shortKey, tickerLabel } from '../format'
import { KnownWalletMark } from '../known-wallet-mark'
import { useHomeSelection } from '../selection'
import { averageAmount } from './lib'
import { useAirdropDetail, useHandles } from './use-data'
import { useExportAll, WalletRowsSkeleton, Wallets } from './wallets'

/** From this width the inspector sits beside the table; below it, it is a modal sheet (full screen on phones). */
const WIDE = '(min-width: 1024px)'

const subscribeWide = (onChange: () => void) => {
  const media = window.matchMedia(WIDE)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

const useWide = () =>
  useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia(WIDE).matches,
    () => true
  )

const Title = ({ airdrop, loading }: { airdrop?: AirdropListItem; loading: boolean }) =>
  !airdrop && loading ? (
    <Skeleton className='w-40' />
  ) : airdrop ? (
    <span className='flex min-w-0 items-center gap-2'>
      <Mark token={airdrop.token} />
      <span className='truncate font-mono'>{formatQuantity(airdrop.totalQty, airdrop.token.decimals)}</span>
      <span className='truncate text-muted'>{tickerLabel(airdrop.token)}</span>
    </span>
  ) : (
    <span>Airdrop</span>
  )

const Subtitle = ({ airdrop }: { airdrop: AirdropListItem }) => {
  const { creatorStakeKey } = airdrop
  const handle = useHandles([creatorStakeKey]).get(creatorStakeKey)

  return (
    <span className='flex flex-wrap gap-x-1.5 font-mono text-2xs text-muted'>
      <span>{dateLabel(airdrop.createdAt)} ·</span>
      {airdrop.method && <span>{methodLabel(airdrop.method)} ·</span>}
      <span className='flex items-center gap-1'>
        by
        <a
          href={getExplorerUrl('stakeKey', creatorStakeKey)}
          target='_blank'
          rel='noopener noreferrer'
          title={creatorStakeKey}
          className='underline hover:text-fg'
        >
          {handle || shortKey(creatorStakeKey)}
        </a>
        <KnownWalletMark stakeKey={creatorStakeKey} side='bottom' />
      </span>
    </span>
  )
}

const Transactions = ({ airdrop, tx, onSelect }: { airdrop: AirdropDetailResponse; tx: string; onSelect: (tx: string) => void }) => (
  <section aria-label='Transactions' className='border-b! border-line'>
    <h3 className='px-4! py-2! text-2xs tracking-wider text-muted uppercase'>Transactions · select to filter wallets</h3>
    <ul className='max-h-52 overflow-y-auto'>
      {airdrop.txs.map((t) => {
        const on = t.txHash === tx
        return (
          <li key={t.txHash} className={cn('flex items-center border-t! border-line', on ? 'bg-sel shadow-[inset_2px_0_0_var(--c-accent)]' : 'hover:bg-hover')}>
            <button
              type='button'
              aria-pressed={on}
              onClick={() => onSelect(on ? '' : t.txHash)}
              className='flex h-9 min-w-0 flex-1 items-center gap-3 px-4! text-left font-mono text-xs focus-visible:-outline-offset-2!'
            >
              <span className='min-w-0 flex-1 truncate'>
                {t.txHash.slice(0, 8)}…{t.txHash.slice(-6)}
              </span>
              <span className='whitespace-nowrap text-muted'>{t.recipientCount.toLocaleString('en-US')} w</span>
              <span className='whitespace-nowrap'>{formatQuantity(t.totalQty, airdrop.token.decimals)}</span>
            </button>
            <a
              href={getExplorerUrl('tx', t.txHash)}
              target='_blank'
              rel='noopener noreferrer'
              aria-label={`Open transaction ${t.txHash} in the explorer`}
              className='px-4! py-2! text-muted hover:text-accent'
            >
              ↗
            </a>
          </li>
        )
      })}
    </ul>
  </section>
)

/** The shape of a loaded airdrop: summary, transactions, wallets. */
const DetailSkeleton = () => (
  <div role='status' aria-label='Loading airdrop'>
    <div className='grid grid-cols-3 gap-3 border-b! border-line px-4! py-3!'>
      {['Wallets', 'Txs', 'Avg / wallet'].map((label) => (
        <Stat
          key={label}
          label={label}
          value={
            <span className='flex h-6 items-center'>
              <Skeleton className='w-14' />
            </span>
          }
        />
      ))}
    </div>
    <div className='border-b! border-line'>
      <p className='px-4! py-2! text-2xs tracking-wider text-muted uppercase'>Transactions</p>
      {Array.from({ length: 2 }, (_, i) => (
        <div key={i} className='flex h-9 items-center justify-between gap-3 border-t! border-line px-4!'>
          <Skeleton className='h-3 w-32' />
          <Skeleton className='h-3 w-24' />
        </div>
      ))}
    </div>
    <p className='flex h-[45px] items-center border-b! border-line px-4! text-2xs tracking-wider text-muted uppercase'>Wallets</p>
    <WalletRowsSkeleton rows={6} />
  </div>
)

const Body = ({ detail, error, retry, version }: { detail?: AirdropDetailResponse; error: string; retry: () => void; version: number }) => {
  const { tx, setTx } = useHomeSelection()
  const known = !!detail?.txs.some((t) => t.txHash === tx)
  const exportAll = useExportAll(detail)

  // A shared link can name a tx this airdrop doesn't have: drop it.
  useEffect(() => {
    if (detail && tx && !known) setTx('')
  }, [detail, tx, known, setTx])

  if (error)
    return (
      <div role='alert' className='flex flex-col items-center gap-3 px-4! py-8!'>
        <Callout tone='danger' title='Could not load this airdrop'>
          {error}
        </Callout>
        <Button onClick={retry}>Try again</Button>
      </div>
    )

  if (!detail) return <DetailSkeleton />

  if (detail.legacy)
    return (
      <div className='px-4! py-4!'>
        <Callout title='No transaction details were recorded.'>
          {"Ada Drop kept only this airdrop's total, so its wallets and transactions can't be listed."}
        </Callout>
      </div>
    )

  const selected = known ? tx : ''

  return (
    <>
      <div className='grid grid-cols-3 gap-3 border-b! border-line px-4! py-3!'>
        <Stat label='Wallets' value={detail.recipientCount.toLocaleString('en-US')} />
        <Stat label='Txs' value={detail.txCount.toLocaleString('en-US')} />
        <Stat label='Avg / wallet' value={averageAmount(detail.totalQty, detail.recipientCount, detail.token.decimals)} />
      </div>
      <Transactions airdrop={detail} tx={selected} onSelect={setTx} />
      <Wallets key={`${detail.id}:${selected}:${version}`} airdrop={detail} tx={selected} exportAll={exportAll} onShowAll={() => setTx('')} />
    </>
  )
}

/** Details of the airdrop in `useHomeSelection().openId`. `listItem` fills the header while the details load. */
export const Inspector = ({ listItem, version }: { listItem?: AirdropListItem; version: number }) => {
  const openId = useHomeSelection((s) => s.openId)
  const close = useHomeSelection((s) => s.close)
  const wide = useWide()
  const { detail, error, retry } = useAirdropDetail(openId, version)
  const airdrop = detail ?? listItem

  const loading = !detail && !error
  const body = openId &&<Body key={openId} detail={detail} error={error} retry={retry} version={version} />

  if (!wide)
    return (
      <Drawer
        open={!!openId}
        onClose={close}
        title={<Title airdrop={airdrop} loading={loading} />}
        description={airdrop && <Subtitle airdrop={airdrop} />}
        width={440}
        className='inspector-sheet max-md:w-screen! max-md:max-w-none! max-md:border-0!'
      >
        {body}
      </Drawer>
    )

  if (!openId) return null

  return (
    <aside data-inspector aria-label='Airdrop details' className='relative flex min-h-0 w-[400px] shrink-0 flex-col border-l! border-line bg-surface 2xl:w-[460px]'>
      <div className='flex min-h-14 shrink-0 items-center gap-3 border-b! border-line px-4! py-2!'>
        <div className='flex min-w-0 flex-1 flex-col'>
          <h2 className='text-sm! font-semibold!'>
            <Title airdrop={airdrop} loading={loading} />
          </h2>
          {airdrop && <Subtitle airdrop={airdrop} />}
        </div>
        <IconButton aria-label='Close' size='sm' variant='ghost' className='border border-line' onClick={close}>
          <CloseIcon />
        </IconButton>
      </div>
      <div className='min-h-0 flex-1 overflow-y-auto'>{body}</div>
      {/* one sweep down the panel's edge each time an airdrop opens */}
      <NeonTail key={openId} shape='left' loop={false} speed={900} tail={160} />
    </aside>
  )
}
