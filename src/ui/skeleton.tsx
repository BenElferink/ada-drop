import type { CSSProperties } from 'react'
import { cn } from './cn'

/** Loading placeholder. Size it with className (`h-4 w-32`) or style. */
export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return <div aria-hidden='true' style={style} className={cn('h-4 animate-shimmer rounded-md bg-surface-2', className)} />
}
