'use client'

import type { Ref } from 'react'
import { useRewardAddress } from '@meshsdk/react'
import { ConnectWallet } from '@/containers/connect-wallet'
import { NewAirdrop } from '@/containers/new-airdrop'
import { useChainLoad } from '@/hooks/useChainLoad'
import { useEpochInfo } from '@/hooks/useEpochInfo'
import { Button, Input, Kbd, SearchIcon, ThemeToggle, toast } from '@/ui'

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
  const { chainLoad } = useChainLoad()
  const { epochInfo } = useEpochInfo()

  return (
    <span className='flex items-center gap-3 font-mono text-xs whitespace-nowrap text-muted max-xl:hidden'>
      {!!chainLoad.load5m && (
        <span className='flex items-center gap-1.5' title='Cardano chain load: 5 minutes · 1 hour · 24 hours'>
          <span className={`size-1.5 rounded-full ${chainLoad.load5m <= 50 ? 'bg-ok' : chainLoad.load5m <= 75 ? 'bg-warn' : 'bg-danger'}`} />
          load {percent(chainLoad.load5m)} · {percent(chainLoad.load1h)} · {percent(chainLoad.load24h)}%
        </span>
      )}
      {!!epochInfo.epoch && (
        <span title='Cardano epoch progress'>
          epoch {epochInfo.epoch} <span className='text-fg'>{percent(epochInfo.percent)}%</span>
        </span>
      )}
    </span>
  )
}

export const TopBar = ({ search, onSearch, searchRef, newRef, onAirdropFinished }: Props) => {
  const connected = !!useRewardAddress()

  // The wallet and New Airdrop containers stay outside `.console`: their popups are still legacy styled-components.
  return (
    <header className='flex min-h-14 shrink-0 flex-wrap items-center gap-x-3.5 gap-y-2 border-b border-line bg-bg px-4 py-2'>
      <div className='console contents'>
        <span className='flex items-center gap-2 text-sm font-semibold whitespace-nowrap'>
          <svg width='22' height='22' viewBox='0 0 24 24' aria-hidden='true'>
            <rect x='1' y='1' width='22' height='22' rx='6' fill='var(--c-accent)' />
            <path d='M12 5.5c2.6 3.1 4.4 5.6 4.4 7.8a4.4 4.4 0 0 1-8.8 0c0-2.2 1.8-4.7 4.4-7.8z' fill='var(--c-on-accent)' />
          </svg>
          ada-drop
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
        <span className='flex-1' />
        <ChainReadout />
        <ThemeToggle />
        {/* Phones: search and New airdrop share a second row */}
        <span aria-hidden='true' className='order-1 basis-full md:hidden' />
      </div>

      <ConnectWallet />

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
    </header>
  )
}
