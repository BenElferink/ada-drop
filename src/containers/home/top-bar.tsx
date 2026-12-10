'use client'

import { useCallback, useEffect, useState, type ReactNode, type Ref } from 'react'
import { useStakeKey } from '@/containers/connect-wallet/weld'
import { ConnectWallet } from '@/containers/connect-wallet'
import { useEpochInfo } from '@/hooks/useEpochInfo'
import { TITLE } from '@/constants'
import { CardanoLogo } from '@/icons/cardano-logo'
import { Button, Input, Kbd, Progress, SearchIcon, Skeleton, ThemeToggle, toast } from '@/ui'

interface Props {
  search: string
  onSearch: (value: string) => void
  searchRef: Ref<HTMLInputElement>
  /** `N` clicks this button. */
  newRef: Ref<HTMLButtonElement>
  /** An airdrop finished here, or kept history was recorded meanwhile: the list refetches. */
  onAirdropsChanged: () => void
}

const percent = (n: number) => n.toFixed(1)

const ChainReadout = () => {
  const { epochInfo, loading: loadingEpoch } = useEpochInfo()

  return (
    <span className='flex items-center gap-3 font-mono text-xs whitespace-nowrap text-muted max-xl:hidden'>
      {loadingEpoch ? (
        // same box as the readout: a line of text, then the bar
        <span role='status' aria-label='Loading epoch' className='flex w-[9ch] flex-col gap-1'>
          <span className='flex h-4 items-center'>
            <Skeleton className='h-3 w-full' />
          </span>
          <Skeleton className='h-1' />
        </span>
      ) : !epochInfo.epoch ? null : (
        <span className='flex flex-col gap-1' title={`Cardano epoch progress: ${percent(epochInfo.percent)}%`}>
          epoch {epochInfo.epoch}
          <Progress label={`Epoch ${epochInfo.epoch} progress: ${percent(epochInfo.percent)}%`} value={epochInfo.percent / 100} className='h-1!' />
        </span>
      )}
    </span>
  )
}

type NewAirdropProps = Parameters<typeof import('@/containers/new-airdrop').NewAirdrop>[0]
type NewAirdropComponent = (props: NewAirdropProps) => ReactNode

// The flow (and the payout SDK it pulls in) is its own chunk: fetched once the page is idle, or on the first click.
let newAirdropModule: Promise<NewAirdropComponent> | null = null
const loadNewAirdrop = () => {
  newAirdropModule ??= import('@/containers/new-airdrop').then((m) => m.NewAirdrop as NewAirdropComponent)
  // a failed fetch (e.g. a deploy replaced the chunk) can be retried by the next click
  newAirdropModule.catch(() => (newAirdropModule = null))
  return newAirdropModule
}

/** Calls `start` once, after mount: opens the flow for the click that loaded it. No `start` (wallet gone): just clears the request. */
const StartOnMount = ({ start, onStarted }: { start?: () => void; onStarted: () => void }) => {
  useEffect(() => {
    start?.()
    onStarted()
  }, [start, onStarted])
  return null
}

/**
 * `NewAirdrop`, loaded on demand. The trigger is rendered here, once, so loading never remounts it; a click before the
 * flow has loaded loads it, then opens it (unless the wallet disconnected meanwhile).
 */
const LazyNewAirdrop = ({ renderTrigger, onFinished, onRecorded }: NewAirdropProps) => {
  const connected = !!useStakeKey()
  const [Flow, setFlow] = useState<NewAirdropComponent | null>(null)
  const [openRequested, setOpenRequested] = useState(false)

  const load = useCallback(
    (onClick: boolean) =>
      loadNewAirdrop().then(
        (component) => setFlow(() => component),
        () => {
          // the idle prefetch fails quietly; a click says why nothing opened
          if (!onClick) return
          setOpenRequested(false)
          toast({ title: 'Could not load the airdrop flow. Check your connection and try again.', tone: 'danger' })
        }
      ),
    []
  )

  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 1_500))
    const cancel = window.cancelIdleCallback ?? window.clearTimeout
    const id = idle(() => void load(false))
    return () => cancel(id)
  }, [load])

  const onStarted = useCallback(() => setOpenRequested(false), [])
  const requestOpen = () => {
    setOpenRequested(true)
    void load(true)
  }

  return (
    <>
      {renderTrigger(requestOpen)}
      {Flow && (
        <Flow
          onFinished={onFinished}
          onRecorded={onRecorded}
          renderTrigger={(start) => openRequested && <StartOnMount start={connected ? start : undefined} onStarted={onStarted} />}
        />
      )}
    </>
  )
}

export const TopBar = ({ search, onSearch, searchRef, newRef, onAirdropsChanged }: Props) => {
  const connected = !!useStakeKey()

  return (
    <header className='flex min-h-14 shrink-0 flex-wrap items-center gap-x-3.5 gap-y-2 border-b border-line bg-bg px-4 py-2'>
      <div className='console contents'>
        <span className='flex items-center gap-2 text-sm font-semibold whitespace-nowrap'>
          <CardanoLogo size={24} />
          {TITLE}
        </span>
        <div className='min-w-0 flex-1 md:max-w-[440px] max-md:order-2'>
          <Input
            ref={searchRef}
            type='search'
            aria-label='Search airdrops'
            placeholder='Search token, stake key, $handle…'
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            leading={<SearchIcon />}
            trailing={<Kbd className='max-md:hidden'>⌘K</Kbd>}
          />
        </div>
      </div>

      <LazyNewAirdrop
        onFinished={onAirdropsChanged}
        onRecorded={onAirdropsChanged}
        renderTrigger={(start) => (
          <div className='console contents'>
            <Button
              className='max-md:order-3'
              ref={newRef}
              variant='primary'
              kbd='N'
              aria-keyshortcuts='n'
              title={connected ? undefined : 'Wallet must be connected to process a new airdrop'}
              onClick={() => (connected ? start() : toast({ title: 'Connect a wallet to start a new airdrop', tone: 'warn' }))}
            >
              New airdrop
            </Button>
          </div>
        )}
      />

      <div className='console contents'>
        <span className='flex-1' />
        <ChainReadout />
        <ThemeToggle />
        {/* Phones: search and New airdrop share a second row */}
        <span aria-hidden='true' className='order-1 basis-full md:hidden' />
      </div>

      <ConnectWallet />
    </header>
  )
}
