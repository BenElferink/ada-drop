import { useState } from 'react'
import { Button, Checkbox, Dialog } from '@/ui'
import { skipUnfrackPrompt } from './helpers/unfrack-reminder'

interface BeforeYouStartProps {
  open: boolean
  onClose: () => void
  /** Go on to the flow: "Ignore", or after "Unfrack.it" opens its tab, so the user comes back to the method choice. */
  onIgnore: () => void
}

export const BeforeYouStart = ({ open, onClose, onIgnore }: BeforeYouStartProps) => {
  const [remember, setRemember] = useState(false)

  // a tick only counts together with "Ignore"
  const close = () => {
    setRemember(false)
    onClose()
  }

  const ignore = () => {
    if (remember) skipUnfrackPrompt()
    setRemember(false)
    onIgnore()
  }

  // the tick is not saved: unfracking is not ignoring the advice
  const unfrack = () => {
    window.open('https://unfrack.it', '_blank', 'noopener noreferrer')
    setRemember(false)
    onIgnore()
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      size='sm'
      title='Before you start'
      footer={
        <>
          <Button size='lg' variant='primary' onClick={unfrack}>
            Unfrack.it ↗
          </Button>
          <Checkbox label={<span className='text-xs text-muted min-[360px]:whitespace-nowrap'>Remember for 30 days</span>} checked={remember} onChange={(e) => setRemember(e.target.checked)} className='ml-auto items-center' />
          <Button size='lg' onClick={ignore}>
            Ignore
          </Button>
        </>
      }
    >
      <div className='flex flex-col items-center gap-4 text-center'>
        <TidyWalletArt />
        <div className='flex flex-col gap-1.5'>
          <p className='font-semibold'>We recommend unfracking your wallet before running an airdrop.</p>
          <p className='text-muted'>A tidier wallet means cheaper transactions and fewer errors.</p>
        </div>
      </div>
    </Dialog>
  )
}

// Our own drawing (not unfrack.it artwork): scattered UTXOs gathered into a few neat stacks.
const SCATTERED = [
  [34, 30, 9], [66, 22, 5], [92, 44, 7], [48, 58, 6], [26, 82, 5],
  [74, 80, 10], [104, 70, 4], [50, 98, 7], [98, 100, 6], [112, 24, 4],
] as const
const STACKS = [
  { x: 218, coins: 3 },
  { x: 258, coins: 5 },
  { x: 298, coins: 4 },
]

const TidyWalletArt = () => (
  <svg viewBox='0 0 360 124' fill='none' aria-hidden='true' className='h-auto w-full rounded-[10px] border border-line bg-surface-2'>
    {SCATTERED.map(([cx, cy, r]) => (
      <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} className='stroke-muted' strokeWidth='1.5' strokeDasharray='3 2.5' />
    ))}
    <path d='M142 62h44m-9-9 9 9-9 9' className='stroke-accent' strokeWidth='2.5' strokeLinecap='round' strokeLinejoin='round' />
    {STACKS.map(({ x, coins }) =>
      Array.from({ length: coins }, (_, i) => <rect key={`${x}-${i}`} x={x} y={92 - i * 14} width='32' height='10' rx='5' className='fill-accent' opacity={1 - i * 0.12} />)
    )}
    <path d='M210 108h128' className='stroke-line' strokeWidth='1.5' strokeLinecap='round' />
  </svg>
)
