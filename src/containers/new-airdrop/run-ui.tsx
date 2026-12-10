import React, { useId, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useKeyDown } from '@/hooks/useKeyDown'
import { StatusType } from '@/@types/status'
import { Badge, Button, Callout, CheckIcon, Progress, SegmentedProgress, Spinner, Stat, TD, TH, THead, TR, Table, Tooltip, WarnIcon, cn, useTheme, type SegmentState, type Tone } from '@/ui'
import type { TxRow, TxRowState } from './helpers/tx-progress'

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
 * Its keys are taken first and go no further: the shell's Enter (Next / Finish) and Escape (Cancel)
 * never see them (#155).
 */
export const ConfirmPopup = ({ open, title, description, note, approveText, denyText, onApprove, onDeny }: ConfirmPopupProps) => {
  const id = useId()
  const { theme } = useTheme()

  useKeyDown({ key: 'Enter', active: open, capture: true }, () => onApprove())
  useKeyDown({ key: 'Escape', active: open, capture: true }, () => onDeny())

  if (!open) return null

  return createPortal(
    <div className={cn('console contents', theme)}>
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

const TX_STATE: Record<TxRowState, { tone: Tone; label: string }> = {
  pending: { tone: 'neutral', label: 'Pending' },
  signing: { tone: 'accent', label: 'Awaiting signature' },
  signed: { tone: 'accent', label: 'Signed' },
  submitted: { tone: 'accent', label: 'Submitted' },
  confirming: { tone: 'accent', label: 'Confirming' },
  confirmed: { tone: 'ok', label: 'Confirmed' },
}

interface PayoutPlanViewProps {
  /** Wallets the plan pays, its TXs, network fees and the lovelace that leaves the wallet. */
  recipients: number
  transactions: number
  fees: string
  adaNeeded: string
  /** Explains `adaNeeded` (payouts or min ADA, service fee, fees). */
  adaNeededHint: string
  rows: TxRow[]
  /** The totals cover only what is left (earlier TXs already paid some wallets). */
  partial?: boolean
  formatFee: (fee: bigint) => string
}

/** The payout before and while it is signed (#147): its totals, and one row per transaction. */
export const PayoutPlanView = ({ recipients, transactions, fees, adaNeeded, adaNeededHint, rows, partial, formatFee }: PayoutPlanViewProps) => {
  // TXs sent before a reload: shown, but their confirmation isn't tracked on this page
  const earlier = rows.filter((r) => r.earlier).length
  const tracked = rows.length - earlier
  const done = rows.filter((r) => !r.earlier && r.state === 'confirmed').length
  const segments: SegmentState[] = rows.map((r) => (r.earlier || r.state === 'confirmed' ? 'done' : r.state === 'pending' ? 'pending' : 'active'))
  const left = partial ? ' left' : ''

  return (
    <section aria-label='Payout plan' className='flex w-full flex-col gap-3 rounded-[10px] border border-line p-4'>
      <div className='grid grid-cols-4 gap-3 max-sm:grid-cols-2'>
        <Stat label={`Recipients${left}`} value={recipients} />
        <Stat label={`Transactions${left}`} value={transactions} />
        <Stat label='Network fees' value={fees} />
        <Stat label='ADA needed' value={<span title={adaNeededHint}>{adaNeeded}</span>} />
      </div>
      <p className='text-xs text-muted'>{adaNeededHint}</p>
      {!!rows.length && (
        <>
          <div className='flex justify-between gap-3 text-xs'>
            <span className='text-muted'>Transactions confirmed</span>
            <span className='font-mono'>
              {done} / {tracked}
              {!!earlier && <span className='text-muted'>{` · ${earlier} sent earlier`}</span>}
            </span>
          </div>
          <SegmentedProgress label='Transactions confirmed' segments={segments} />
          <div className='overflow-hidden rounded-[9px] border border-line'>
            <Table minWidth={420} className='[&_tbody_tr:last-child>td]:border-b-0'>
              <THead className='bg-surface-2'>
                <tr>
                  <TH className='w-12'>TX</TH>
                  <TH numeric>Wallets</TH>
                  <TH numeric>Fee</TH>
                  <TH>Status</TH>
                  <TH>Tx Hash</TH>
                </tr>
              </THead>
              <tbody>
                {rows.map((row, i) => (
                  <TR key={i}>
                    <TD mono>{i + 1}</TD>
                    <TD mono numeric>
                      {row.recipients ?? '—'}
                    </TD>
                    <TD mono numeric muted>
                      {row.fee !== undefined ? formatFee(row.fee) : '—'}
                    </TD>
                    <TD>
                      {row.earlier ? <Badge tone='neutral'>Sent earlier</Badge> : <Badge tone={TX_STATE[row.state].tone}>{TX_STATE[row.state].label}</Badge>}
                    </TD>
                    <TD mono muted title={row.txHash}>
                      {row.txHash ? `${row.txHash.slice(0, 6)}…${row.txHash.slice(-4)}` : '—'}
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </div>
        </>
      )}
    </section>
  )
}
