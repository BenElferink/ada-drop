import { afterEach, describe, expect, it, vi } from 'vitest'
import { UNFRACK_REMINDER_KEY, UNFRACK_REMINDER_MS, isUnfrackPromptSkipped, skipUnfrackPrompt } from './unfrack-reminder'

const NOW = 1_800_000_000_000

const stubStorage = (initial?: string) => {
  const data = new Map<string, string>(initial === undefined ? [] : [[UNFRACK_REMINDER_KEY, initial]])
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  })
  return data
}

afterEach(() => vi.unstubAllGlobals())

describe('unfrack reminder', () => {
  it('shows the prompt when nothing is stored, and reading stores nothing', () => {
    const data = stubStorage()
    expect(isUnfrackPromptSkipped(NOW)).toBe(false)
    expect(data.size).toBe(0)
  })

  it('skips for exactly 30 days', () => {
    const data = stubStorage()
    skipUnfrackPrompt(NOW)
    expect(UNFRACK_REMINDER_MS).toBe(2_592_000_000)
    expect([...data]).toEqual([[UNFRACK_REMINDER_KEY, String(NOW + UNFRACK_REMINDER_MS)]])
    expect(isUnfrackPromptSkipped(NOW)).toBe(true)
    expect(isUnfrackPromptSkipped(NOW + UNFRACK_REMINDER_MS - 1)).toBe(true)
    expect(isUnfrackPromptSkipped(NOW + UNFRACK_REMINDER_MS)).toBe(false)
  })

  it.each(['', 'nonsense', 'Infinity', String(NOW + UNFRACK_REMINDER_MS + 1)])('shows the prompt for the stored value %j', (value) => {
    stubStorage(value)
    expect(isUnfrackPromptSkipped(NOW)).toBe(false)
  })

  it('shows the prompt, without throwing, when storage is blocked', () => {
    const blocked = () => {
      throw new Error('blocked')
    }
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked })
    expect(() => skipUnfrackPrompt(NOW)).not.toThrow()
    expect(isUnfrackPromptSkipped(NOW)).toBe(false)
  })
})
