import type { ReactNode } from 'react'
import { cn } from './cn'

/** A keyboard key. `inverse` is for use on accent / danger fills. */
export function Kbd({ children, tone = 'default', className }: { children: ReactNode; tone?: 'default' | 'inverse'; className?: string }) {
  return (
    <kbd
      className={cn(
        'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] px-1.5 font-mono text-2xs font-normal',
        tone === 'default' ? 'border border-line bg-surface-2 text-muted' : 'bg-black/15 text-current',
        className,
      )}
    >
      {children}
    </kbd>
  )
}

/** Keys followed by what they do, e.g. `↑ ↓ navigate`. */
export function KbdHint({ keys, children, className }: { keys: string[]; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs text-muted', className)}>
      {keys.map((k) => (
        <Kbd key={k}>{k}</Kbd>
      ))}
      <span className='ml-0.5'>{children}</span>
    </span>
  )
}
