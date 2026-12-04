'use client'

import { cloneElement, useId, type ReactElement, type ReactNode } from 'react'
import { cn } from './cn'

const SIDES = {
  top: 'bottom-full left-1/2 mb-1.5 -translate-x-1/2',
  bottom: 'top-full left-1/2 mt-1.5 -translate-x-1/2',
  left: 'right-full top-1/2 mr-1.5 -translate-y-1/2',
  right: 'left-full top-1/2 ml-1.5 -translate-y-1/2',
} as const

/** Hover / focus hint for a single focusable child. Short text only; never the only place information lives. */
export function Tooltip({ content, side = 'top', children }: { content: ReactNode; side?: keyof typeof SIDES; children: ReactElement<{ 'aria-describedby'?: string }> }) {
  const id = useId()
  return (
    <span className='group/tooltip relative inline-flex'>
      {cloneElement(children, { 'aria-describedby': id })}
      <span
        role='tooltip'
        id={id}
        className={cn(
          'pointer-events-none invisible absolute z-50 rounded-md border border-line bg-surface-2 px-2 py-1 text-xs whitespace-nowrap text-fg opacity-0 shadow-[0_8px_24px_var(--c-shadow)] transition-opacity',
          'group-focus-within/tooltip:visible group-focus-within/tooltip:opacity-100 group-hover/tooltip:visible group-hover/tooltip:opacity-100',
          SIDES[side],
        )}
      >
        {content}
      </span>
    </span>
  )
}
