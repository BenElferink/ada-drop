import type { ReactNode } from 'react'
import { cn } from './cn'

export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'danger'

const BADGE: Record<Tone, string> = {
  neutral: 'bg-surface-2 text-muted',
  accent: 'bg-accent-soft text-accent',
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  danger: 'bg-danger-soft text-danger',
}

const DOT: Record<Tone, string> = {
  neutral: 'bg-muted',
  accent: 'bg-accent',
  ok: 'bg-ok',
  warn: 'bg-warn',
  danger: 'bg-danger',
}

export function Badge({ tone = 'neutral', dot, children, className }: { tone?: Tone; dot?: boolean; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex h-[18px] items-center gap-1 rounded px-1.5 text-2xs font-semibold', BADGE[tone], className)}>
      {dot && <Dot tone={tone} />}
      {children}
    </span>
  )
}

/** Small status dot. Give it a `label` when nothing next to it says what it means. */
export function Dot({ tone = 'ok', label, className }: { tone?: Tone; label?: string; className?: string }) {
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn('inline-block size-1.5 shrink-0 rounded-full', DOT[tone], className)}
    />
  )
}
