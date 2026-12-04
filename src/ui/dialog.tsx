'use client'

import { useId, type ReactNode } from 'react'
import { IconButton } from './button'
import { cn } from './cn'
import { CloseIcon } from './icons'
import { useModal } from './use-modal'

const SIZES = { sm: 'w-[420px]', md: 'w-[560px]', lg: 'w-[800px]', xl: 'w-[1120px]' } as const

export type DialogProps = {
  open: boolean
  onClose: () => void
  title: ReactNode
  description?: ReactNode
  /** Extra header content after the title, e.g. a <Stepper>. */
  header?: ReactNode
  footer?: ReactNode
  size?: keyof typeof SIZES
  /** false: Escape and backdrop clicks don't close it, and the close button is hidden. */
  dismissible?: boolean
  /** Remove body padding (for full-bleed tables or split layouts). */
  flush?: boolean
  className?: string
  children?: ReactNode
}

/** Centered modal. Full-screen on phones. Render it inside a `.console` root. */
export function Dialog({ open, onClose, title, description, header, footer, size = 'md', dismissible = true, flush, className, children }: DialogProps) {
  const modal = useModal(open, onClose, dismissible)
  const id = useId()
  return (
    <dialog
      {...modal}
      aria-labelledby={`${id}-title`}
      aria-describedby={description ? `${id}-desc` : undefined}
      className={cn(
        'm-auto max-h-[calc(100dvh-32px)] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-[14px] border border-line bg-surface p-0 text-fg',
        'shadow-[0_40px_100px_var(--c-shadow)] backdrop:bg-scrim open:flex open:animate-pop-in',
        'max-sm:h-dvh max-sm:max-h-none max-sm:w-screen max-sm:max-w-none max-sm:rounded-none max-sm:border-0',
        SIZES[size],
        className,
      )}
    >
      <div className='flex min-h-[52px] shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-[18px] py-2'>
        <div className='mr-2 flex flex-col'>
          <h2 id={`${id}-title`} className='text-sm font-semibold'>
            {title}
          </h2>
          {description && (
            <p id={`${id}-desc`} className='text-xs text-muted'>
              {description}
            </p>
          )}
        </div>
        {header}
        <span className='flex-1' />
        {dismissible && (
          <IconButton aria-label='Close' size='sm' variant='ghost' className='border border-line' onClick={onClose}>
            <CloseIcon />
          </IconButton>
        )}
      </div>
      <div className={cn('min-h-0 flex-1 overflow-y-auto', !flush && 'px-6 py-5')}>{children}</div>
      {footer && <div className='flex min-h-[60px] shrink-0 items-center gap-2.5 border-t border-line px-[18px] py-3'>{footer}</div>}
    </dialog>
  )
}
