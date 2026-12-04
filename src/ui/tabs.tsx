'use client'

import { useId, type ReactNode } from 'react'
import { cn } from './cn'
import { rovingKeyDown } from './roving'

export type TabItem<T extends string> = { value: T; label: ReactNode; count?: number | string }

/** Underlined tabs. Renders the tab list and wraps `children` (the active panel) in a tabpanel. */
export function Tabs<T extends string>({
  items,
  value,
  onChange,
  'aria-label': ariaLabel,
  className,
  children,
}: {
  items: TabItem<T>[]
  value: T
  onChange: (value: T) => void
  'aria-label': string
  className?: string
  children?: ReactNode
}) {
  const id = useId()
  const values = items.map((t) => t.value)
  const tabId = (v: T) => `${id}-tab-${v}`
  return (
    <div className={className}>
      <div role='tablist' aria-label={ariaLabel} className='flex gap-4 border-b border-line'>
        {items.map((t) => {
          const on = t.value === value
          return (
            <button
              key={t.value}
              id={tabId(t.value)}
              type='button'
              role='tab'
              aria-selected={on}
              aria-controls={`${id}-panel`}
              tabIndex={on ? 0 : -1}
              data-roving
              onClick={() => onChange(t.value)}
              onKeyDown={(e) => rovingKeyDown(e, values, value, onChange)}
              className={cn(
                '-mb-px flex h-9 items-center gap-1.5 border-b-2 whitespace-nowrap transition-colors',
                on ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg',
              )}
            >
              {t.label}
              {t.count !== undefined && <span className='font-mono text-xs text-muted'>{t.count}</span>}
            </button>
          )
        })}
      </div>
      {children !== undefined && (
        <div role='tabpanel' id={`${id}-panel`} aria-labelledby={tabId(value)} tabIndex={0} className='pt-4 focus-visible:outline-offset-4'>
          {children}
        </div>
      )}
    </div>
  )
}
