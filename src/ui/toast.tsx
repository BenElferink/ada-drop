'use client'

import { useSyncExternalStore, type ReactNode } from 'react'
import { cn } from './cn'
import { CheckIcon, CloseIcon, InfoIcon, WarnIcon } from './icons'

export type ToastTone = 'neutral' | 'ok' | 'warn' | 'danger'
export type ToastInput = {
  title: ReactNode
  description?: ReactNode
  tone?: ToastTone
  /** ms; 0 keeps it until dismissed. Default 5000. */
  duration?: number
  /** Skip it while a toast with the same tone, title and description is still showing. */
  unique?: boolean
}
type ToastItem = ToastInput & { id: number }

let items: ToastItem[] = []
let nextId = 1
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

/** Show a toast from anywhere (no hook needed). Returns its id. Needs one <Toaster /> mounted. */
export function toast(input: ToastInput) {
  if (input.unique) {
    const tone = input.tone ?? 'neutral'
    const same = items.find((t) => t.tone === tone && t.title === input.title && t.description === input.description)
    if (same) return same.id
  }
  const id = nextId++
  items = [...items, { tone: 'neutral', duration: 5000, ...input, id }]
  emit()
  const duration = input.duration ?? 5000
  if (duration > 0) setTimeout(() => dismissToast(id), duration)
  return id
}

export function dismissToast(id: number) {
  items = items.filter((t) => t.id !== id)
  emit()
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}
const EMPTY: ToastItem[] = []

const ICON: Record<ToastTone, ReactNode> = {
  neutral: <InfoIcon className='text-muted' />,
  ok: <CheckIcon className='text-ok' />,
  warn: <WarnIcon className='text-warn' />,
  danger: <WarnIcon className='text-danger' />,
}

/** Mount once near the app root. */
export function Toaster() {
  const list = useSyncExternalStore(subscribe, () => items, () => EMPTY)
  // Below the New Airdrop modal (z-[999]) and its popups: a toast never covers the modal's buttons (#198).
  // Native <dialog>s sit in the top layer, above any z-index, as they already did.
  return (
    <div aria-live='polite' className='console pointer-events-none fixed right-4 bottom-4 z-[998] flex w-[min(360px,calc(100vw-32px))] flex-col gap-2 bg-transparent'>
      {list.map((t) => (
        <div
          key={t.id}
          role={t.tone === 'danger' ? 'alert' : 'status'}
          className='pointer-events-auto flex animate-toast-in items-start gap-3 rounded-[10px] border border-line bg-surface p-3 shadow-[0_12px_40px_var(--c-shadow)]'
        >
          <span className='mt-0.5 shrink-0'>{ICON[t.tone ?? 'neutral']}</span>
          <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
            <span className='font-medium'>{t.title}</span>
            {t.description && <span className='text-xs break-words text-muted'>{t.description}</span>}
          </div>
          <button type='button' aria-label='Dismiss' onClick={() => dismissToast(t.id)} className={cn('-m-1 grid size-6 shrink-0 place-items-center rounded-md text-muted hover:bg-hover hover:text-fg')}>
            <CloseIcon width={12} height={12} />
          </button>
        </div>
      ))}
    </div>
  )
}
