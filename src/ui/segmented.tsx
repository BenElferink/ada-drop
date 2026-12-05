'use client'

import type { ReactNode } from 'react'
import { cn } from './cn'
import { rovingKeyDown } from './roving'

export type SegmentedOption<T extends string> = { value: T; label: ReactNode }

/** Small single-choice switcher (e.g. All / Mine). Arrow keys move the selection. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  'aria-label': ariaLabel,
  className,
}: {
  options: SegmentedOption<T>[]
  value: T
  onChange: (value: T) => void
  'aria-label': string
  className?: string
}) {
  const values = options.map((o) => o.value)
  return (
    <div role='radiogroup' aria-label={ariaLabel} className={cn('inline-flex gap-0.5 rounded-[7px] bg-surface-2 p-0.5', className)}>
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            type='button'
            role='radio'
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            data-roving
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => rovingKeyDown(e, values, value, onChange)}
            className={cn(
              'h-6 rounded-[5px] px-2.5 text-xs whitespace-nowrap transition-colors',
              on ? 'bg-surface text-fg shadow-[0_1px_2px_var(--c-shadow)]' : 'text-muted hover:text-fg',
            )}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}
