import { afterEach, describe, expect, it, vi } from 'vitest'
import { dismissToast, toast } from './toast'

const shown: number[] = []
const show = (...args: Parameters<typeof toast>) => {
  const id = toast(...args)
  shown.push(id)
  return id
}

afterEach(() => {
  shown.splice(0).forEach(dismissToast)
  vi.useRealTimers()
})

describe('toast unique', () => {
  it('stacks identical toasts by default', () => {
    expect(show({ title: 'Wallet connected', tone: 'ok' })).not.toBe(show({ title: 'Wallet connected', tone: 'ok' }))
  })

  it('skips an identical toast while the first is showing', () => {
    const first = show({ unique: true, title: 'Wallet connected', tone: 'ok' })
    expect(show({ unique: true, title: 'Wallet connected', tone: 'ok' })).toBe(first)
  })

  it('shows it again once the first is gone', () => {
    vi.useFakeTimers()
    const first = show({ unique: true, title: 'Wallet connected', tone: 'ok' })
    vi.advanceTimersByTime(5000)
    expect(show({ unique: true, title: 'Wallet connected', tone: 'ok' })).not.toBe(first)
  })

  it('treats a different tone, title or description as a new toast', () => {
    const first = show({ unique: true, title: 'Failed to connect wallet', description: 'a', tone: 'danger' })
    expect(show({ unique: true, title: 'Failed to connect wallet', description: 'b', tone: 'danger' })).not.toBe(first)
    expect(show({ unique: true, title: 'Failed to connect wallet', description: 'a', tone: 'warn' })).not.toBe(first)
  })
})
