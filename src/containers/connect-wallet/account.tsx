import { useEffect, useState, type FC } from 'react'
import { useWalletStore } from '@/store'
import { formatTokenAmountFromChain } from '@/functions/formatTokenAmount'
import { truncateStringInMiddle } from '@/functions/truncateStringInMiddle'
import { CheckIcon, IconButton, Skeleton, toast } from '@/ui'
import { resolveAdaHandle } from './handle'

const ADA_DECIMALS = 6

const CopyIcon = () => (
  <svg width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='2' strokeLinecap='round' strokeLinejoin='round' aria-hidden='true'>
    <rect x='9' y='9' width='11' height='11' rx='2' />
    <path d='M5 15V5a1 1 0 0 1 1-1h9' />
  </svg>
)

const Label: FC<{ children: string }> = ({ children }) => <dt className='text-2xs tracking-wider text-muted uppercase'>{children}</dt>

/** The connected wallet: $handle (if any), stake key and ADA balance. */
export const Account: FC<{ stakeKey: string; lovelaces: number }> = ({ stakeKey, lovelaces }) => {
  const handle = resolveAdaHandle(useWalletStore((s) => s.assets))
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(stakeKey)
      setCopied(true)
    } catch {
      toast({ title: 'Could not copy the stake key', tone: 'danger' })
    }
  }

  return (
    <dl className='flex flex-col gap-4 border-b border-line px-5 py-4'>
      {handle && (
        <div className='flex flex-col gap-0.5'>
          <Label>Handle</Label>
          <dd className='font-mono text-base font-semibold break-all'>{handle}</dd>
        </div>
      )}
      <div className='flex flex-col gap-0.5'>
        <Label>Stake key</Label>
        <dd className='flex items-center gap-2'>
          <span className='font-mono' title={stakeKey}>
            {truncateStringInMiddle(stakeKey, 12) || <Skeleton className='h-3 w-[27ch]' />}
          </span>
          <IconButton aria-label={copied ? 'Stake key copied' : 'Copy stake key'} size='sm' variant='ghost' disabled={!stakeKey} onClick={copy}>
            {copied ? <CheckIcon width={14} height={14} className='text-ok' /> : <CopyIcon />}
          </IconButton>
        </dd>
      </div>
      <div className='flex flex-col gap-0.5'>
        <Label>Balance</Label>
        <dd className='font-mono text-base font-semibold'>
          {stakeKey ? (
            `₳ ${formatTokenAmountFromChain(lovelaces, ADA_DECIMALS, false).toLocaleString('en-US', { maximumFractionDigits: ADA_DECIMALS })}`
          ) : (
            <span className='flex h-5 items-center'>
              <Skeleton className='w-28' />
            </span>
          )}
        </dd>
      </div>
    </dl>
  )
}
