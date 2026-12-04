'use client'

import { useEffect, useRef } from 'react'

type ModalState = { open: boolean; dismissible: boolean; onClose: () => void }

type DialogLike = { showModal: () => void }
type TargetEvent = { target: unknown; currentTarget: unknown }
type CancelEvent = { preventDefault: () => void }

/**
 * Event handlers for a native <dialog> driven by a React `open` prop. Pure so it can be unit tested.
 * `press` remembers whether the current pointer press started on the backdrop.
 */
export function createModalHandlers(state: ModalState, press: { current: boolean } = { current: false }) {
  const { open, dismissible, onClose } = state
  return {
    // Only a press that both starts and ends on the backdrop closes the dialog. A drag that starts inside
    // (e.g. selecting text in an input) and is released over the backdrop also fires `click` with the
    // <dialog> as target, and must not close it.
    onPointerDown: (e: TargetEvent) => {
      press.current = e.target === e.currentTarget
    },
    onClick: (e: TargetEvent) => {
      const started = press.current
      press.current = false
      if (dismissible && started && e.target === e.currentTarget) onClose()
    },
    // Escape.
    onCancel: (e: CancelEvent) => {
      e.preventDefault()
      if (dismissible) onClose()
    },
    // Fires after every close. When React still has `open` true, the close didn't come from React
    // (a `<form method="dialog">` submit, or the browser closing it): report it so state stays in sync.
    // A non-dismissible dialog is reopened instead, so it stays locked.
    onClose: (e: { currentTarget: unknown }) => {
      if (!open) return
      if (dismissible) onClose()
      else (e.currentTarget as DialogLike).showModal()
    },
  }
}

/**
 * Drives a native <dialog> as a modal: top layer, focus trap, Escape and focus return come from the browser.
 * `dismissible: false` keeps it open on Escape / backdrop click (e.g. while a payout runs).
 * Returns the ref to put on the <dialog>.
 */
export function useModal(open: boolean, onClose: () => void, dismissible = true) {
  const ref = useRef<HTMLDialogElement>(null)
  const press = useRef(false)

  // Listeners are rebound with the latest props. The native `close` event is dispatched after this
  // commit's effects, so a close caused by `open=false` below sees `open: false` and doesn't call onClose.
  useEffect(() => {
    const d = ref.current
    if (!d) return
    const h = createModalHandlers({ open, dismissible, onClose }, press)
    const pairs = [
      ['pointerdown', h.onPointerDown],
      ['click', h.onClick],
      ['cancel', h.onCancel],
      ['close', h.onClose],
    ] as const
    pairs.forEach(([type, fn]) => d.addEventListener(type, fn as EventListener))
    return () => pairs.forEach(([type, fn]) => d.removeEventListener(type, fn as EventListener))
  }, [open, dismissible, onClose])

  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    else if (!open && d.open) d.close()
  }, [open])

  useEffect(() => {
    if (!open) return
    const root = document.documentElement
    const prev = root.style.overflow
    root.style.overflow = 'hidden'
    return () => {
      root.style.overflow = prev
    }
  }, [open])

  return ref
}
