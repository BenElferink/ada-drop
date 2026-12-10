/**
 * Whether a payout run is going on in this page (H1, #155): the modal won't close silently and the
 * browser asks before leaving while one is. Page-wide, because a run outlives the step that started it.
 */
import { useSyncExternalStore } from 'react'

let running = 0
const listeners = new Set<() => void>()

const onBeforeUnload = (e: BeforeUnloadEvent) => {
  e.preventDefault()
  // older browsers show the prompt only with a return value
  e.returnValue = ''
}

/** Marks a run started; call the returned function once it ended (any number of times). */
export const markPayoutRunning = (): (() => void) => {
  running += 1
  if (running === 1 && typeof window !== 'undefined') window.addEventListener('beforeunload', onBeforeUnload)
  listeners.forEach((l) => l())
  let ended = false
  return () => {
    if (ended) return
    ended = true
    running -= 1
    if (running === 0 && typeof window !== 'undefined') window.removeEventListener('beforeunload', onBeforeUnload)
    listeners.forEach((l) => l())
  }
}

export const isPayoutRunning = () => running > 0

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const usePayoutRunning = () => useSyncExternalStore(subscribe, isPayoutRunning, () => false)
