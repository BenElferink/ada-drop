import React, { FC, useEffect, useMemo, useState } from 'react'
import Image from 'next/image'
import { LINKS } from '@/constants'
import { useConnectedWallet } from '@/hooks'
import { extractError, truncateStringInMiddle } from '@/functions'
import { useWallet } from '@ada-anvil/weld/react'
import { Badge, Button, Callout, Dot, Drawer, Skeleton, Spinner, buttonClass, toast } from '@/ui'
import { Account } from './account'
import { useChangeAddress, useConnectedWalletKey, useWalletRows } from './weld'
import { useWalletDrawer } from './store'

export { useWalletDrawer } from './store'

const ConnectButton: FC<{ onClick: () => void }> = ({ onClick }) => {
  const name = useConnectedWalletKey()
  const connected = !!name
  const connecting = useWalletDrawer((s) => !!s.pendingWalletId)

  const address = useChangeAddress()
  const wallets = useWalletRows()
  const walletAppInfo = useMemo(() => (!!name ? wallets.find((x) => x.id === name && x.installed) : undefined), [wallets, name])

  if (connected)
    return (
      <Button onClick={onClick} className='font-mono text-xs' aria-haspopup='dialog'>
        <Dot tone='ok' label='Connected' className='size-2' />
        {!!walletAppInfo?.icon && <Image src={walletAppInfo.icon} alt='' width={16} height={16} priority unoptimized />}
        {truncateStringInMiddle(address, 7) || <Skeleton className='h-3 w-[17ch]' />}
      </Button>
    )

  return (
    // not disabled while connecting: the drawer stays reachable
    <Button onClick={onClick} aria-haspopup='dialog' aria-busy={connecting || undefined} className='relative'>
      {connecting && <Spinner className='absolute inset-0 m-auto' label='Connecting wallet' />}
      <span className={connecting ? 'opacity-0' : undefined}>Connect wallet</span>
    </Button>
  )
}

const GetWallet = () => (
  <div className='flex flex-col items-center gap-3 px-5 pb-6'>
    <p className='text-muted'>No wallets installed...</p>
    <a href={LINKS['GET_WALLET']} target='_blank' rel='noopener noreferrer' className={buttonClass({ variant: 'primary', size: 'lg' })}>
      Get a wallet
    </a>
  </div>
)

export const ConnectWallet = () => {
  const { connectAsync, disconnect, isConnecting: connecting } = useWallet('connectAsync', 'disconnect', 'isConnecting')
  const name = useConnectedWalletKey()
  const connected = !!name
  const [error, setError] = useState<unknown>(null)
  const { stakeKey, lovelaces } = useConnectedWallet()
  const wallets = useWalletRows()
  const { isOpen, open, close, pendingWalletId, setPendingWalletId } = useWalletDrawer()

  const handleConnect = async (walletId: string) => {
    setPendingWalletId(walletId)
    setError(null)
    try {
      await connectAsync(walletId)
    } catch (e) {
      setError(e)
    } finally {
      setPendingWalletId('')
    }
  }

  const handleDisconnect = () => {
    disconnect()
    toast({ unique: true, tone: 'ok', title: 'Wallet disconnected' })
  }

  useEffect(() => {
    if (connected && stakeKey) {
      toast({ unique: true, tone: 'ok', title: 'Wallet connected' })
      close()
    }
  }, [connected, stakeKey, close])

  useEffect(() => {
    if (error) toast({ unique: true, tone: 'danger', title: 'Failed to connect wallet', description: extractError(error).message })
  }, [error])

  // `console contents`: Console styles without adding a box to the header that hosts the button
  return (
    <div className='console contents'>
      <ConnectButton onClick={open} />

      <Drawer
        open={isOpen}
        onClose={close}
        title={connected ? 'Wallet' : 'Connect wallet'}
        footer={
          connected ? (
            <Button size='lg' className='w-full' disabled={connecting} onClick={handleDisconnect}>
              Disconnect
            </Button>
          ) : undefined
        }
      >
        {!!error && (
          <div className='px-5 pt-4'>
            <Callout tone='danger' title='Failed to connect wallet'>
              {extractError(error).message}
            </Callout>
          </div>
        )}

        {connected && <Account stakeKey={stakeKey} lovelaces={lovelaces} />}

        <ul className='flex flex-col gap-2 px-5 py-4'>
          {wallets.map((w) => (
            <li key={`wallet-${w.id}`}>
              {w.installed ? (
                <button
                  type='button'
                  disabled={connected || connecting}
                  onClick={() => handleConnect(w.id)}
                  className='flex w-full items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2.5 text-left transition-colors enabled:hover:bg-hover disabled:opacity-55'
                >
                  <Image src={w.icon} alt='' width={28} height={28} unoptimized />
                  <span className='flex min-w-0 flex-1 flex-col'>
                    <span className='font-medium capitalize'>
                      {w.name.toLowerCase().replace('wallet', '').trim()}
                      {w.id === 'nufiSnap' ? ' (experimental)' : ''}
                    </span>
                    <span className='font-mono text-2xs text-muted'>version: {w.version}</span>
                  </span>
                  {connected && name === w.id && <Badge tone='ok'>Connected</Badge>}
                  {pendingWalletId === w.id && <Spinner className='size-4 text-accent' label='Connecting' />}
                </button>
              ) : (
                <div className='flex w-full items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2.5 opacity-55'>
                  <Image src={w.icon} alt='' width={28} height={28} unoptimized />
                  <span className='flex min-w-0 flex-1 flex-col'>
                    <span className='font-medium capitalize'>{w.name.toLowerCase().replace('wallet', '').trim()}</span>
                    <span className='font-mono text-2xs text-muted'>not installed</span>
                  </span>
                  {!!w.website && (
                    <a href={w.website} target='_blank' rel='noopener noreferrer' className={buttonClass({ size: 'sm' })} aria-label={`Install ${w.name}`}>
                      Install
                    </a>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>

        {!wallets.some((w) => w.installed) && <GetWallet />}
      </Drawer>
    </div>
  )
}
