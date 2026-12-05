import type { CSSProperties } from 'react'
import { cn } from './cn'

/** Loading placeholder. Size it with className (`h-4 w-32`) or style. */
export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  // a span, so it can sit inside buttons and headings
  return <span aria-hidden='true' style={style} className={cn('block h-4 animate-shimmer rounded-md bg-line motion-reduce:animate-none', className)} />
}
