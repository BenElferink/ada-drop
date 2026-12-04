import React, { useId, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useDarkMode } from '@odigos/ui-kit/store'
import { useKeyDown } from '@odigos/ui-kit/hooks'
import { StatusType } from '@odigos/ui-kit/types'
import { Button, Callout, CheckIcon, Progress, Spinner, Tooltip, WarnIcon, cn } from '@/ui'

/** Presentational pieces of the snapshot and payout steps. No airdrop logic lives here. */

const base = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const

export const DownloadIcon = () => (
  <svg width='14' height='14' viewBox='0 0 24 24' {...base}>
    <path d='M12 4v12M7 11l5 5 5-5M4 20h16' />
  </svg>
)

export const SendIcon = () => (
  <svg width='14' height='14' viewBox='0 0 24 24' {...base}>
    <path d='M7 7h13l-4-4M17 17H4l4 4' />
  </svg>
)

export const PlusIcon = () => (
  <svg width='14' height='14' viewBox='0 0 24 24' {...base}>
    <path d='M12 5v14M5 12h14' />
  </svg>
)

export const statusTone = (type: StatusType) =>
  type === StatusType.Error ? 'danger' : type === StatusType.Warning ? 'warn' : type === StatusType.Success ? 'ok' : 'neutral'

/** The step's status line ({ type, title, message }), as a callout. */
export const StatusNote = ({ type, title, message }: { type: StatusType; title: string; message: string }) => {
  if (!title && !message) return null
  const urgent = type === StatusType.Error || type === StatusType.Warning

  return (
    <div role={urgent ? 'alert' : 'status'} className='w-full'>
      <Callout tone={statusTone(type)} title={title} className='[&>span:nth-child(2)]:min-w-0 [&>span:nth-child(2)]:break-words'>
        {message}
      </Callout>
    </div>
  )
}

/** Label, count and bar. Hidden while `max` is 0. Done (`current === max`) turns green. */
export const ProgressRow = ({ label, current, max }: { label: string; current: number; max: number }) => {
  if (!max) return null
  const isDone = current === max
  const percent = isDone ? 100 : Math.round((100 / max) * current)

  return (
    <div className='flex w-full flex-col gap-2'>
      <div className='flex items-center justify-between gap-3 text-xs'>
        <span className='flex items-center gap-2 text-muted'>
          {isDone ? <CheckIcon width={14} height={14} className='text-ok' /> : <Spinner className='text-accent' />}
          {label}
        </span>
        <span className='font-mono'>
          {current} / {max} · {percent}%
        </span>
      </div>
      <Progress label={label} tone={isDone ? 'ok' : 'accent'} value={percent / 100} />
    </div>
  )
}

interface ConfirmPopupProps {
  open: boolean
  title: string
  description?: string
  note?: ReactNode
  approveText: string
  denyText: string
  onApprove: () => void
  onDeny: () => void
}

/**
 * Small confirm popup that keeps the legacy WarningModal's keys: Enter approves and Escape denies
 * (window listeners), a click outside denies. A portal above the New Airdrop shell, like the shell itself.
 */
export const ConfirmPopup = ({ open, title, description, note, approveText, denyText, onApprove, onDeny }: ConfirmPopupProps) => {
  const id = useId()
  const { darkMode } = useDarkMode()

  useKeyDown({ key: 'Enter', active: open }, () => onApprove())
  useKeyDown({ key: 'Escape', active: open }, () => onDeny())

  if (!open) return null

  return createPortal(
    <div className={cn('console contents', darkMode ? 'dark' : 'light')}>
      <div className='fixed inset-0 z-[1000] flex items-center justify-center p-4' onClick={onDeny}>
        <div
          role='dialog'
          aria-modal='true'
          aria-labelledby={`${id}-title`}
          onClick={(e) => e.stopPropagation()}
          className='flex w-[440px] max-w-full animate-pop-in flex-col gap-4 rounded-[14px] border border-line bg-surface p-6 text-fg shadow-[0_40px_100px_var(--c-shadow)]'
        >
          <h2 id={`${id}-title`} className='text-base! font-semibold!'>
            {title}
          </h2>
          {description && <p className='font-mono text-xs break-all text-muted'>{description}</p>}
          {note}
          <div className='flex justify-end gap-2.5'>
            <Button size='lg' onClick={onDeny}>
              {denyText}
            </Button>
            <Button size='lg' variant='primary' kbd={String.fromCodePoint(0x21b5)} onClick={onApprove}>
              {approveText}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}

const ROW_STATUS = {
  [StatusType.Success]: { box: 'bg-ok-soft text-ok', icon: <CheckIcon width={11} height={11} strokeWidth={3} /> },
  [StatusType.Error]: { box: 'bg-danger-soft text-danger', icon: <WarnIcon width={11} height={11} strokeWidth={2.5} /> },
} as Partial<Record<StatusType, { box: string; icon: ReactNode }>>

/** Per-recipient status circle: paid, pending, or below the minimum. The text shows on hover / focus. */
export const RowStatus = ({ status, text }: { status: StatusType; text: string }) => {
  const look = ROW_STATUS[status]

  return (
    <Tooltip side='right' content={text}>
      <span
        tabIndex={0}
        role='img'
        aria-label={text}
        className={cn('grid size-5 shrink-0 place-items-center rounded-full', look ? look.box : 'bg-surface-2 text-muted')}
      >
        {look ? look.icon : <span className='size-1.5 rounded-full bg-current' />}
      </span>
    </Tooltip>
  )
}
