import type { ReactNode } from 'react'
import { cn } from './cn'
import { CheckIcon, InfoIcon, WarnIcon } from './icons'

const TONES = {
  neutral: { box: 'bg-surface-2', icon: <InfoIcon className='text-muted' /> },
  ok: { box: 'bg-ok-soft', icon: <CheckIcon className='text-ok' /> },
  warn: { box: 'bg-warn-soft', icon: <WarnIcon className='text-warn' /> },
  accent: { box: 'bg-accent-soft', icon: <WarnIcon className='text-accent' /> },
  danger: { box: 'bg-danger-soft', icon: <WarnIcon className='text-danger' /> },
} as const

/** Inline notice with an optional action on the right (e.g. "3 wallets below ₳1 … Round up"). */
export function Callout({ tone = 'neutral', title, children, action, className }: { tone?: keyof typeof TONES; title?: ReactNode; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex items-center gap-3 rounded-[9px] border border-line px-3 py-2.5', TONES[tone].box, className)}>
      <span className='shrink-0'>{TONES[tone].icon}</span>
      <span className='flex-1'>
        {title && <span className='font-semibold'>{title} </span>}
        {children && <span className='text-muted'>{children}</span>}
      </span>
      {action && <span className='shrink-0'>{action}</span>}
    </div>
  )
}
