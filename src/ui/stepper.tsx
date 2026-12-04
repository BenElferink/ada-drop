import { Fragment } from 'react'
import { cn } from './cn'

/** Wizard progress, as in the New Airdrop header: done steps get a check, the current one is highlighted. */
export function Stepper({ steps, current, className }: { steps: string[]; current: number; className?: string }) {
  return (
    <ol aria-label='Progress' className={cn('flex flex-wrap items-center gap-1', className)}>
      {steps.map((title, i) => {
        const done = i < current
        const active = i === current
        return (
          <Fragment key={title}>
            <li
              aria-current={active ? 'step' : undefined}
              className={cn('flex h-[30px] items-center gap-2 rounded-[7px] px-2.5', active ? 'bg-accent-soft text-fg' : 'text-muted')}
            >
              <span className={cn('font-mono text-2xs', done ? 'text-ok' : active ? 'text-accent' : 'text-muted')}>
                {done ? (
                  <svg width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='3' strokeLinecap='round' strokeLinejoin='round' aria-label='done'>
                    <path d='m5 12 5 5 9-10' />
                  </svg>
                ) : (
                  String(i + 1).padStart(2, '0')
                )}
              </span>
              {title}
            </li>
            {i < steps.length - 1 && (
              <li aria-hidden='true' className='text-muted'>
                <svg width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='2' strokeLinecap='round' strokeLinejoin='round'>
                  <path d='m9 6 6 6-6 6' />
                </svg>
              </li>
            )}
          </Fragment>
        )
      })}
    </ol>
  )
}
