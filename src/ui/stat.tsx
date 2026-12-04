import type { ReactNode } from 'react'
import { cn } from './cn'

/** Uppercase label over a mono figure (inspector header cells, payout summary). */
export function Stat({ label, value, className }: { label: ReactNode; value: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-0.5', className)}>
      <span className='text-2xs tracking-[0.04em] text-muted uppercase'>{label}</span>
      <span className='font-mono text-base'>{value}</span>
    </div>
  )
}

/** Muted key, mono value, dashed divider: one row of a summary list. */
export function SummaryRow({ label, value, className }: { label: ReactNode; value: ReactNode; className?: string }) {
  return (
    <div className={cn('flex justify-between gap-3 border-b border-dashed border-line pb-3', className)}>
      <span className='text-muted'>{label}</span>
      <span className='text-right font-mono'>{value}</span>
    </div>
  )
}
