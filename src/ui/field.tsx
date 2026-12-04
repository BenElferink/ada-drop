'use client'

import { useId, type InputHTMLAttributes, type ReactNode, type Ref, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'
import { cn } from './cn'

/*
 * Note on `!` utilities: app/globals.css keeps the legacy kit's unlayered `input { all: unset }` rule, which beats
 * every layered Tailwind utility (kept so screens look as they did before #69). The few layout utilities
 * an <input> needs are marked important.
 */

const FRAME =
  'rounded-lg border border-line bg-surface text-fg transition-[border-color,box-shadow] hover:border-muted/50 aria-invalid:border-danger data-invalid:border-danger'
const FRAME_FOCUS = 'focus-within:border-accent focus-within:shadow-[0_0_0_3px_var(--c-accent-soft)]'

export type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> & {
  /** Icon or text before the value (e.g. a search icon). */
  leading?: ReactNode
  /** Content after the value (e.g. a unit, a Kbd, a clear button). */
  trailing?: ReactNode
  invalid?: boolean
  /** Monospace value: addresses, hashes, amounts. */
  mono?: boolean
  /** 28px tall instead of 34px. */
  dense?: boolean
  wrapperClassName?: string
  ref?: Ref<HTMLInputElement>
}

export function Input({ leading, trailing, invalid, mono, dense, className, wrapperClassName, disabled, ...rest }: InputProps) {
  return (
    <div
      data-invalid={invalid || undefined}
      className={cn(
        'flex w-full items-center gap-2 px-2.5',
        dense ? 'h-7' : 'h-[34px]',
        FRAME,
        FRAME_FOCUS,
        disabled && 'opacity-55',
        wrapperClassName,
      )}
    >
      {leading && <span className='flex shrink-0 items-center text-muted'>{leading}</span>}
      <input
        aria-invalid={invalid || undefined}
        disabled={disabled}
        className={cn(
          'h-full! min-w-0! flex-1! border-0 bg-transparent p-0 outline-none disabled:cursor-not-allowed',
          mono && 'font-mono! text-xs!',
          className,
        )}
        {...rest}
      />
      {trailing && <span className='flex shrink-0 items-center gap-1 text-muted'>{trailing}</span>}
    </div>
  )
}

export type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean; mono?: boolean; ref?: Ref<HTMLTextAreaElement> }

export function Textarea({ invalid, mono, className, rows = 4, ...rest }: TextareaProps) {
  return (
    <textarea
      rows={rows}
      aria-invalid={invalid || undefined}
      className={cn(
        'block w-full resize-y px-2.5 py-2 outline-none focus-visible:outline-none disabled:opacity-55',
        FRAME,
        'focus:border-accent focus:shadow-[0_0_0_3px_var(--c-accent-soft)]',
        mono && 'font-mono text-xs',
        className,
      )}
      {...rest}
    />
  )
}

export type SelectOption = { value: string; label: string; disabled?: boolean }

export type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'children'> & {
  options: SelectOption[]
  /** Shown as a disabled first option when no value is selected. */
  placeholder?: string
  invalid?: boolean
  dense?: boolean
  ref?: Ref<HTMLSelectElement>
}

/** Native select (keyboard + mobile pickers for free), Console-styled. */
export function Select({ options, placeholder, invalid, dense, className, ...rest }: SelectProps) {
  return (
    <div className={cn('relative w-full', className)}>
      <select
        aria-invalid={invalid || undefined}
        className={cn(
          'w-full appearance-none pr-8 pl-2.5 outline-none focus-visible:outline-none disabled:opacity-55',
          dense ? 'h-7' : 'h-[34px]',
          FRAME,
          'focus:border-accent focus:shadow-[0_0_0_3px_var(--c-accent-soft)]',
        )}
        {...rest}
      >
        {placeholder && (
          <option value='' disabled>
            {placeholder}
          </option>
        )}
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
      <svg
        aria-hidden='true'
        width='14'
        height='14'
        viewBox='0 0 24 24'
        fill='none'
        stroke='currentColor'
        strokeWidth='2'
        strokeLinecap='round'
        strokeLinejoin='round'
        className='pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-muted'
      >
        <path d='m6 9 6 6 6-6' />
      </svg>
    </div>
  )
}

/**
 * Label + control + hint/error. The render prop gets the ids to wire up:
 * `<Field label='Amount'>{(p) => <Input {...p} />}</Field>`
 */
export function Field({
  label,
  hint,
  error,
  className,
  children,
}: {
  label: ReactNode
  hint?: ReactNode
  error?: ReactNode
  className?: string
  children: (props: { id: string; 'aria-describedby'?: string; invalid?: boolean }) => ReactNode
}) {
  const id = useId()
  const noteId = `${id}-note`
  const note = error || hint
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className='text-xs font-medium text-muted'>
        {label}
      </label>
      {children({ id, 'aria-describedby': note ? noteId : undefined, invalid: !!error || undefined })}
      {note && (
        <span id={noteId} className={cn('text-xs', error ? 'text-danger' : 'text-muted')}>
          {note}
        </span>
      )}
    </div>
  )
}
