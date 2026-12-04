import { cn } from './cn'

const FILL = { accent: 'bg-accent', ok: 'bg-ok', danger: 'bg-danger' } as const

/** Continuous bar. `value` is 0–1. */
export function Progress({ value, tone = 'accent', label, className }: { value: number; tone?: keyof typeof FILL; label: string; className?: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100)
  return (
    <div role='progressbar' aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className={cn('h-1.5 overflow-hidden rounded-full bg-surface-2', className)}>
      <div className={cn('h-full rounded-full transition-[width] duration-300', FILL[tone])} style={{ width: `${pct}%` }} />
    </div>
  )
}

export type SegmentState = 'done' | 'active' | 'pending' | 'failed'

const SEGMENT: Record<SegmentState, string> = { done: 'bg-ok', active: 'bg-accent', pending: 'bg-transparent', failed: 'bg-danger' }

/** One segment per batch / step, as in the payout TX batches bar. */
export function SegmentedProgress({ segments, label, className }: { segments: SegmentState[]; label: string; className?: string }) {
  const done = segments.filter((s) => s === 'done').length
  return (
    <div
      role='progressbar'
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={segments.length}
      aria-valuenow={done}
      aria-valuetext={`${done} of ${segments.length}`}
      className={cn('flex h-1.5 gap-[3px] overflow-hidden rounded-full bg-surface-2', className)}
    >
      {segments.map((s, i) => (
        <div key={i} className={cn('flex-1 transition-colors', SEGMENT[s])} />
      ))}
    </div>
  )
}
