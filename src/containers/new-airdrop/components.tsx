import React, { type FC, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { Badge, Button, Callout, IconButton, Input, type InputProps, Skeleton, Spinner, Tooltip } from '@/ui'

/** Console building blocks shared by the New Airdrop steps. */

export const PlusIcon = () => (
  <svg width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='2' strokeLinecap='round' aria-hidden='true'>
    <path d='M12 5v14M5 12h14' />
  </svg>
)

export const TrashIcon = () => (
  <svg
    width='14'
    height='14'
    viewBox='0 0 24 24'
    fill='none'
    stroke='currentColor'
    strokeWidth='2'
    strokeLinecap='round'
    strokeLinejoin='round'
    aria-hidden='true'
  >
    <path d='M4 7h16M10 11v6M14 11v6M5 7l1 13h12l1-13M9 7V4h6v3' />
  </svg>
)

export const StepHeading = ({ title, description, action }: { title: string; description: ReactNode; action?: ReactNode }) => (
  <div className='flex w-full flex-wrap items-start gap-4'>
    <div className='flex min-w-0 flex-1 flex-col gap-1'>
      <h2 className='text-xl! font-semibold! tracking-[-0.01em]'>{title}</h2>
      <p className='text-muted'>{description}</p>
    </div>
    {action}
  </div>
)

export const ErrorNote = ({ message }: { message: string }) => (
  <div role='alert' className='w-full'>
    <Callout tone='danger' title={message} />
  </div>
)

export const Loading = ({ label }: { label: string }) => (
  <div role='status' className='flex w-full flex-col items-center justify-center gap-3 py-10 text-muted'>
    <Spinner className='size-6! text-accent' />
    <span>{label}</span>
  </div>
)

interface DisclosureProps {
  /** false renders the children as they are, with no toggle. */
  collapsible: boolean
  label: string
  open: boolean
  onToggle: () => void
  children: ReactNode
}

/** A collapsed section for options most airdrops don't need; its fields keep their values while closed. */
export const Disclosure = ({ collapsible, label, open, onToggle, children }: DisclosureProps) =>
  !collapsible ? (
    <>{children}</>
  ) : (
    <div className='flex w-full flex-col gap-3'>
      <button type='button' aria-expanded={open} onClick={onToggle} className='flex items-center gap-1.5 self-start text-sm font-medium text-muted hover:text-fg'>
        <svg
          width='12'
          height='12'
          viewBox='0 0 24 24'
          fill='none'
          stroke='currentColor'
          strokeWidth='2'
          strokeLinecap='round'
          strokeLinejoin='round'
          aria-hidden='true'
          className={open ? 'rotate-90 transition-transform' : 'transition-transform'}
        >
          <path d='m9 6 6 6-6 6' />
        </svg>
        {label}
      </button>
      {open && children}
    </div>
  )

/** Hint behind an "?" next to a label. */
export const Hint = ({ text }: { text: string }) => (
  <Tooltip side='bottom' content={<span className='block w-56 whitespace-normal'>{text}</span>}>
    <span tabIndex={0} aria-label={text} className='inline-grid size-4 place-items-center rounded-full border border-line text-2xs text-muted'>
      ?
    </span>
  </Tooltip>
)

/** Keys typed into a field stay in the field (so Escape doesn't ask to cancel); Enter still reaches the "Next" handler. */
export const TextInput = (props: InputProps) => (
  <Input
    {...props}
    onKeyDown={(e) => {
      if (e.key !== 'Enter') e.stopPropagation()
    }}
  />
)

type LabeledInputProps = InputProps & {
  label: string
  hint?: string
  error?: string
}

export const LabeledInput = ({ label, hint, error, required, wrapperClassName, ...rest }: LabeledInputProps) => {
  const id = useId()

  return (
    <div className={`flex min-w-0 flex-col gap-1.5 ${wrapperClassName || ''}`}>
      <div className='flex items-center gap-1.5'>
        <label htmlFor={id} className='text-xs font-medium text-muted'>
          {label}
          {required && <span aria-hidden='true'> *</span>}
        </label>
        {hint && <Hint text={hint} />}
      </div>
      <TextInput id={id} required={required} invalid={!!error} aria-describedby={error ? `${id}-error` : undefined} {...rest} />
      {error && (
        <span id={`${id}-error`} className='text-xs text-danger'>
          {error}
        </span>
      )}
    </div>
  )
}

interface InputListProps {
  value: string[]
  onChange: (values: string[]) => void
  title: string
  tooltip?: string
  errorMessage?: string
  /** The rows are being looked up: a spinner beside the title. */
  busy?: boolean
}

/**
 * A growable list of text rows. Behaves like the legacy kit's InputList:
 * `value` only seeds the rows, and `onChange` gets the non-empty rows whenever they change.
 */
export const InputList: FC<InputListProps> = ({ value, onChange, title, tooltip, errorMessage, busy }) => {
  const [rows, setRows] = useState<string[]>(value)

  useEffect(() => {
    if (!rows.length) setRows([''])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const validRows = rows.filter((str) => !!str.trim())
  const recordedRows = useRef(JSON.stringify(validRows))

  useEffect(() => {
    const stringified = JSON.stringify(validRows)

    // Only trigger onChange if the non-empty rows have changed
    if (recordedRows.current !== stringified) {
      recordedRows.current = stringified
      onChange(validRows)
    }
  }, [validRows, onChange])

  const handleInputChange = (val: string, idx: number) => {
    setRows((prev) => {
      const payload = [...prev]
      payload[idx] = val
      return payload
    })
  }

  const isMinRows = rows.length <= 1
  const isAddButtonDisabled = rows.some((input) => input.trim() === '')
  const isDelButtonDisabled = isMinRows && isAddButtonDisabled

  return (
    <div className='flex w-full flex-col gap-2'>
      <div className='flex items-center gap-1.5'>
        <span className='text-xs font-medium text-muted'>{title}</span>
        {tooltip && <Hint text={tooltip} />}
        {busy && <Spinner className='text-accent' label={`Checking ${title}`} />}
      </div>

      {rows.map((val, idx) => (
        <div key={`input-list-${idx}`} className='flex items-center gap-2'>
          <TextInput
            mono
            aria-label={`${title} ${idx + 1}`}
            value={val}
            onChange={(e) => handleInputChange(e.target.value, idx)}
            invalid={!!errorMessage}
            autoFocus={!val && !isMinRows && idx === rows.length - 1}
          />
          <IconButton
            aria-label='Remove row'
            variant='ghost'
            disabled={isDelButtonDisabled}
            onClick={() => {
              if (isMinRows) handleInputChange('', idx)
              else setRows((prev) => prev.filter((_, i) => i !== idx))
            }}
          >
            <TrashIcon />
          </IconButton>
        </div>
      ))}

      {!!errorMessage && <span className='text-xs text-danger'>{errorMessage}</span>}

      <Button size='sm' className='self-start' leading={<PlusIcon />} disabled={isAddButtonDisabled} onClick={() => setRows((prev) => [...prev, ''])}>
        Add new
      </Button>
    </div>
  )
}

export interface ResolvedItem {
  id: string
  /** Shown before the ID, e.g. a pool ticker or DRep name. */
  name?: string
  badge?: { tone: 'ok' | 'warn' | 'neutral'; label: string }
  href: string
}

const shortResolvedId = (id: string) => (id.length > 24 ? `${id.slice(0, 14)}…${id.slice(-8)}` : id)

/** What the typed IDs resolved to: name, short canonical ID, status and an explorer link. */
export const ResolvedList = ({ label, items }: { label: string; items: ResolvedItem[] }) => (
  <ul aria-label={label} className='flex w-full flex-col rounded-[10px] border border-line'>
    {items.map(({ id, name, badge, href }) => (
      <li key={id} className='flex h-10 items-center gap-3 border-b border-line px-3 last:border-b-0'>
        <span className='min-w-0 flex-1 truncate text-sm' title={id}>
          {name ? (
            <>
              <span className='font-medium'>{name}</span> <span className='font-mono text-xs text-muted'>{shortResolvedId(id)}</span>
            </>
          ) : (
            <span className='font-mono text-xs'>{shortResolvedId(id)}</span>
          )}
        </span>
        {badge && <Badge tone={badge.tone}>{badge.label}</Badge>}
        <a
          href={href}
          target='_blank'
          rel='noopener noreferrer'
          aria-label={`Open ${name || id} on cardanoscan`}
          className='text-xs whitespace-nowrap text-muted hover:text-accent'
        >
          cardanoscan ↗
        </a>
      </li>
    ))}
  </ul>
)

/** Placeholder rows while a list of IDs is looked up again. */
export const ResolvedListSkeleton = ({ label, count }: { label: string; count: number }) => (
  <div role='status' aria-label={label} className='flex w-full flex-col rounded-[10px] border border-line'>
    {Array.from({ length: count }, (_, i) => (
      <div key={i} className='flex h-10 items-center justify-between gap-3 border-b border-line px-3 last:border-b-0'>
        <Skeleton className='h-3 w-48' />
        <Skeleton className='h-3 w-16' />
      </div>
    ))}
  </div>
)
