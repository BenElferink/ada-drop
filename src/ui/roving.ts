import type { KeyboardEvent } from 'react'

/** Arrow / Home / End handling for a row of options where only the selected one is tabbable. */
export function rovingKeyDown<T>(e: KeyboardEvent<HTMLElement>, values: T[], current: T, select: (v: T) => void) {
  const i = values.indexOf(current)
  let next = -1
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % values.length
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (i - 1 + values.length) % values.length
  else if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = values.length - 1
  if (next < 0) return
  e.preventDefault()
  select(values[next])
  const buttons = e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[data-roving]')
  buttons?.[next]?.focus()
}
