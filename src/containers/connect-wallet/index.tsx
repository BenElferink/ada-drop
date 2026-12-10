import React, { FC, useEffect, useMemo, useRef, useState } from 'react'
import Image from 'next/image'
import { LINKS } from '@/constants'
import { useConnectedWallet } from '@/hooks'
import { extractError, truncateStringInMiddle } from '@/functions'
import { useWallet } from '@ada-anvil/weld/react'
import { Badge, Button, Callout, Dot, Drawer, Skeleton, Spinner, buttonClass, toast } from '@/ui'
import { Account } from './account'
import { useChangeAddress, useConnectedWalletKey, useWalletRows } from './weld'
import { useWalletDrawer } from './store'
import { confirmConnectedWallet, forgetWalletProof, SIGN_DECLINED_MESSAGE, walletProofRefusal, walletProofState, type DataSigningApi } from './write-token'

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
  const { isOpen, open, close, pendingWalletId, setPendingWalletId, notice, setNotice, recheck } = useWalletDrawer()

  // Connecting signs the airdrop-history proof right after the wallet is enabled (#135). A decline
  // cancels the connect; a wallet that can't sign data connects without one.
  const handleConnect = async (walletId: string) => {
    setPendingWalletId(walletId)
    setError(null)
    setNotice(null)
    try {
      const wallet = await connectAsync(walletId)
      if (!(await confirmConnectedWallet(wallet.handler.enabledApi as DataSigningApi, wallet.stakeAddressBech32, window.location.host))) {
        disconnect()
        setNotice(SIGN_DECLINED_MESSAGE)
        return
      }
      // the server refused the signature (#177): connected, but the history waits for a new one
      const refusal = walletProofRefusal(wallet.stakeAddressBech32)
      if (refusal)
        toast({
          unique: true,
          tone: 'warn',
          duration: 0,
          title: "The airdrop history didn't accept this wallet's signature",
          description: `${refusal}. Payouts still work, but aren't saved to the history until it signs one that is accepted: disconnect, then connect again to sign a new one.`,
        })
      // this wallet's airdrop history that waited for it
      void import('@/containers/new-airdrop/helpers/payout-history').then((m) => m.retryPendingHistory())
    } catch (e) {
      setError(e)
    } finally {
      setPendingWalletId('')
    }
  }

  const handleDisconnect = () => {
    if (stakeKey) forgetWalletProof(stakeKey)
    disconnect()
    toast({ unique: true, tone: 'ok', title: 'Wallet disconnected' })
  }

  // A wallet restored on load (or switched to another account) without a live proof is treated as
  // disconnected: connecting again signs again (#135). An account that already has its own live
  // token in this browser stays connected: that token is its own.
  const lastStakeRef = useRef('')
  useEffect(() => {
    if (!connected || !stakeKey || pendingWalletId) return
    const switched = !!lastStakeRef.current && lastStakeRef.current !== stakeKey
    lastStakeRef.current = stakeKey
    if (walletProofState(stakeKey) !== 'missing') return
    disconnect()
    // a reason given with the request (requestReconnect) is kept
    if (!useWalletDrawer.getState().notice)
      setNotice(
        switched
        ? 'Your wallet switched to another account. Connect again to confirm it.'
          : 'Connect your wallet again and sign the confirmation message, so the airdrops it pays can be saved to their history.',
      )
    open()
  }, [connected, stakeKey, pendingWalletId, recheck, disconnect, setNotice, open])

  useEffect(() => {
    if (connected && stakeKey && !pendingWalletId && walletProofState(stakeKey) !== 'missing') {
      toast({ unique: true, tone: 'ok', title: 'Wallet connected' })
      close()
    }
  }, [connected, stakeKey, pendingWalletId, close])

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
        {!!notice && !connected && (
          <div className='px-5 pt-4'>
            <Callout tone='warn' title='Connect your wallet again'>
              {notice}
            </Callout>
          </div>
        )}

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
