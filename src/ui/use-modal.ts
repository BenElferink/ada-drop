'use client'

import { useEffect, useRef, type MouseEvent, type SyntheticEvent } from 'react'

/**
 * Drives a native <dialog> as a modal: top layer, focus trap, Escape and focus return come from the browser.
 * `dismissible: false` keeps it open on Escape / backdrop click (e.g. while a payout runs).
 */
export function useModal(open: boolean, onClose: () => void, dismissible = true) {
  const ref = useRef<HTMLDialogElement>(null)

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

  return {
    ref,
    onCancel: (e: SyntheticEvent<HTMLDialogElement>) => {
      e.preventDefault()
      if (dismissible) onClose()
    },
    // A click whose target is the <dialog> itself landed on the backdrop (content fills the box).
    onClick: (e: MouseEvent<HTMLDialogElement>) => {
      if (dismissible && e.target === e.currentTarget) onClose()
    },
  }
}
