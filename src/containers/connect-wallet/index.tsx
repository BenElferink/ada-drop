import React, { FC, useEffect, useMemo } from 'react'
import Image from 'next/image'
import { LINKS } from '@/constants'
import { useConnectedWallet } from '@/hooks'
import { StatusType } from '@odigos/ui-kit/types'
import { useNotificationStore } from '@odigos/ui-kit/store'
import { extractError, truncateStringInMiddle } from '@/functions'
import { useAddress, useWallet, useWalletList } from '@meshsdk/react'
import { Badge, Button, Callout, Dot, Drawer, buttonClass } from '@/ui'
import { Account } from './account'
import { useWalletDrawer } from './store'

export { useWalletDrawer } from './store'

const ConnectButton: FC<{ onClick: () => void }> = ({ onClick }) => {
  const { connected, name } = useWallet()

  const address = useAddress()
  const installedWallets = useWalletList()
  const walletAppInfo = useMemo(() => (!!name ? installedWallets.find((x) => x.id === name) : undefined), [installedWallets, name])

  if (connected)
    return (
      <Button onClick={onClick} className='font-mono text-xs' aria-haspopup='dialog'>
        <Dot tone='ok' label='Connected' className='size-2' />
        {!!walletAppInfo?.icon && <Image src={walletAppInfo.icon} alt='' width={16} height={16} priority unoptimized />}
        {truncateStringInMiddle(address, 7) || '...'}
      </Button>
    )

  return (
    <Button onClick={onClick} aria-haspopup='dialog'>
      Connect wallet
    </Button>
  )
}

const ErrorNoWallets = () => (
  <div className='flex flex-col items-center gap-3 px-5 py-10'>
    <p className='text-muted'>No wallets installed...</p>
    <a href={LINKS['GET_WALLET']} target='_blank' rel='noopener noreferrer' className={buttonClass({ variant: 'primary', size: 'lg' })}>
      Get a Wallet
    </a>
  </div>
)

export const ConnectWallet = () => {
  const { addNotification } = useNotificationStore()
  const { connect, disconnect, connecting, connected, error, name } = useWallet()
  const { stakeKey, lovelaces } = useConnectedWallet()
  const installedWallets = useWalletList()
  const { isOpen, open, close } = useWalletDrawer()

  const handleConnect = async (walletId: string) => {
    try {
      await connect(walletId)
    } catch (e) {
      addNotification({ type: StatusType.Error, message: extractError(e).message })
    }
  }

  const handleDisconnect = () => {
    disconnect()
    addNotification({ type: StatusType.Success, title: 'Wallet disconnected' })
  }

  useEffect(() => {
    if (connected && stakeKey) {
      addNotification({ type: StatusType.Success, title: 'Wallet connected' })
      close()
    }
  }, [connected, stakeKey, addNotification, close])

  useEffect(() => {
    if (error) addNotification({ type: StatusType.Error, title: 'Failed to connect wallet', message: extractError(error).message })
  }, [error, addNotification])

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
        {!installedWallets.length ? (
          <ErrorNoWallets />
        ) : (
          <>
            {!!error && (
              <div className='px-5 pt-4'>
                <Callout tone='danger' title='Failed to connect wallet'>
                  {extractError(error).message}
                </Callout>
              </div>
            )}

            {connected && <Account stakeKey={stakeKey} lovelaces={lovelaces} />}

            <ul className='flex flex-col gap-2 px-5 py-4'>
              {[...installedWallets]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((w) => (
                  <li key={`wallet-${w.id}`}>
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
                    </button>
                  </li>
                ))}
            </ul>
          </>
        )}
      </Drawer>
    </div>
  )
}
