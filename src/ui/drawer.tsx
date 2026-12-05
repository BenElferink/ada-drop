'use client'

import { useId, type ReactNode } from 'react'
import { IconButton } from './button'
import { cn } from './cn'
import { CloseIcon } from './icons'
import { NeonTail, type NeonShape } from './neon-tail'
import { useModal } from './use-modal'

// The border that faces the page: one sweep of light runs along it each time the sheet opens.
const NEON_EDGE: Record<keyof typeof SIDES, NeonShape> = { right: 'left', left: 'right', bottom: 'top' }

const SIDES = {
  right: 'mr-0 ml-auto h-dvh max-h-none border-l open:animate-sheet-right',
  left: 'mr-auto ml-0 h-dvh max-h-none border-r open:animate-sheet-left',
  bottom: 'mt-auto mb-0 w-screen max-w-none max-h-[85dvh] rounded-t-[14px] border-t open:animate-sheet-bottom',
} as const

export type DrawerProps = {
  open: boolean
  onClose: () => void
  title: ReactNode
  description?: ReactNode
  side?: keyof typeof SIDES
  /** Panel width in px for left/right sheets (capped at the viewport). Default 420. */
  width?: number
  footer?: ReactNode
  dismissible?: boolean
  className?: string
  children?: ReactNode
}

/** Side or bottom sheet (wallet drawer, mobile inspector). Render it inside a `.console` root. */
export function Drawer({ open, onClose, title, description, side = 'right', width = 420, footer, dismissible = true, className, children }: DrawerProps) {
  const ref = useModal(open, onClose, dismissible)
  const id = useId()
  return (
    <dialog
      ref={ref}
      aria-labelledby={`${id}-title`}
      aria-describedby={description ? `${id}-desc` : undefined}
      style={side === 'bottom' ? undefined : { width: `min(${width}px, 100vw)` }}
      className={cn(
        'my-0 flex-col overflow-hidden border-line bg-surface p-0 text-fg shadow-[0_0_60px_var(--c-shadow)] backdrop:bg-scrim open:flex',
        side === 'bottom' && 'mx-0',
        SIDES[side],
        className,
      )}
    >
      <div className='flex min-h-14 shrink-0 items-center gap-3 border-b border-line px-5 py-2'>
        <div className='flex flex-1 flex-col'>
          <h2 id={`${id}-title`} className='text-sm font-semibold'>
            {title}
          </h2>
          {description && (
            <p id={`${id}-desc`} className='text-xs text-muted'>
              {description}
            </p>
          )}
        </div>
        {dismissible && (
          <IconButton aria-label='Close' size='sm' variant='ghost' className='border border-line' onClick={onClose}>
            <CloseIcon />
          </IconButton>
        )}
      </div>
      <div className='min-h-0 flex-1 overflow-y-auto'>{children}</div>
      {footer && <div className='flex shrink-0 items-center gap-2.5 border-t border-line px-5 py-3'>{footer}</div>}
      {/* after the slide-in; a sheet clips its content, so the light runs just inside the border */}
      {open && <NeonTail shape={NEON_EDGE[side]} edge='inside' loop={false} speed={900} tail={160} delay={0.16} />}
    </dialog>
  )
}
