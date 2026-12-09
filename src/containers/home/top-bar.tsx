'use client'

import type { Ref } from 'react'
import { useStakeKey } from '@/containers/connect-wallet/weld'
import { ConnectWallet } from '@/containers/connect-wallet'
import { NewAirdrop } from '@/containers/new-airdrop'
import { useChainLoad } from '@/hooks/useChainLoad'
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
  onAirdropFinished: () => void
}

const percent = (n: number) => n.toFixed(1)

const ChainReadout = () => {
  const { chainLoad, loading: loadingChain } = useChainLoad()
  const { epochInfo, loading: loadingEpoch } = useEpochInfo()

  return (
    <span className='flex items-center gap-3 font-mono text-xs whitespace-nowrap text-muted max-xl:hidden'>
      {loadingChain ? (
        <Skeleton className='h-3 w-[26ch]' />
      ) : !chainLoad.load5m ? null : (
        <span className='flex items-center gap-1.5' title='Cardano chain load: 5 minutes · 1 hour · 24 hours'>
          <span className={`size-1.5 rounded-full ${chainLoad.load5m <= 50 ? 'bg-ok' : chainLoad.load5m <= 75 ? 'bg-warn' : 'bg-danger'}`} />
          load {percent(chainLoad.load5m)} · {percent(chainLoad.load1h)} · {percent(chainLoad.load24h)}%
        </span>
      )}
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

export const TopBar = ({ search, onSearch, searchRef, newRef, onAirdropFinished }: Props) => {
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

      <NewAirdrop
        onFinished={onAirdropFinished}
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
