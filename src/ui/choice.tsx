'use client'

import type { InputHTMLAttributes, ReactNode, Ref } from 'react'
import { cn } from './cn'

type BoxProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  label?: ReactNode
  /** Secondary line under the label. */
  description?: ReactNode
  ref?: Ref<HTMLInputElement>
}

// The real <input> stays in the DOM (keyboard, forms, screen readers) but is visually hidden; the span
// after it is the visual. `sr-only!` is important because of the unlayered `input { all: unset }` rule in app/globals.css.
const RING = 'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent'

function Wrap({ label, description, disabled, className, children }: { label?: ReactNode; description?: ReactNode; disabled?: boolean; className?: string; children: ReactNode }) {
  return (
    <label className={cn('relative inline-flex items-start gap-2.5', disabled ? 'cursor-not-allowed opacity-55' : 'cursor-pointer', className)}>
      {children}
      {(label || description) && (
        <span className='flex flex-col'>
          {label && <span className='text-sm text-fg'>{label}</span>}
          {description && <span className='text-xs text-muted'>{description}</span>}
        </span>
      )}
    </label>
  )
}

export function Checkbox({ label, description, className, disabled, ...rest }: BoxProps) {
  return (
    <Wrap label={label} description={description} disabled={disabled} className={className}>
      <input type='checkbox' disabled={disabled} className='peer sr-only!' {...rest} />
      <span
        aria-hidden='true'
        className={cn(
          'mt-0.5 grid size-4 shrink-0 place-items-center rounded-[4px] border border-line bg-surface text-on-accent transition-colors',
          'peer-checked:border-accent peer-checked:bg-accent [&>svg]:opacity-0 peer-checked:[&>svg]:opacity-100',
          RING,
        )}
      >
        <svg width='11' height='11' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='3.5' strokeLinecap='round' strokeLinejoin='round'>
          <path d='m5 12 5 5 9-10' />
        </svg>
      </span>
    </Wrap>
  )
}

/** On/off switch. Same props as Checkbox; announced as a switch. */
export function Toggle({ label, description, className, disabled, ...rest }: BoxProps) {
  return (
    <Wrap label={label} description={description} disabled={disabled} className={className}>
      <input type='checkbox' role='switch' disabled={disabled} className='peer sr-only!' {...rest} />
      <span
        aria-hidden='true'
        className={cn(
          'relative mt-px h-[18px] w-8 shrink-0 rounded-full border border-line bg-surface-2 transition-colors',
          'peer-checked:border-accent peer-checked:bg-accent peer-checked:[&>span]:translate-x-3.5 peer-checked:[&>span]:bg-on-accent',
          RING,
        )}
      >
        <span className='absolute top-px left-px size-3.5 rounded-full bg-muted transition-transform' />
      </span>
    </Wrap>
  )
}
