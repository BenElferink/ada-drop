'use client'

import { useCallback, useSyncExternalStore } from 'react'
import { cn } from './cn'

export type Theme = 'light' | 'dark'

export const THEME_STORAGE_KEY = 'ada-drop:theme'

/**
 * Inline in <head> before anything paints: applies the stored choice, or the OS preference
 * when nothing is stored, so there is no theme flash on load.
 */
export const themeInitScript = `(function(){try{var k=${JSON.stringify(THEME_STORAGE_KEY)};var s=localStorage.getItem(k);var d=s==='dark'||(s!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d);document.documentElement.dataset.theme=d?'dark':'light'}catch(e){}})()`

const MEDIA = '(prefers-color-scheme: dark)'
const listeners = new Set<() => void>()

function readStored(): Theme | null {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY)
    return v === 'dark' || v === 'light' ? v : null
  } catch {
    return null
  }
}

function resolve(): Theme {
  return readStored() ?? (window.matchMedia(MEDIA).matches ? 'dark' : 'light')
}

function apply(theme: Theme) {
  const root = document.documentElement
  root.classList.toggle('dark', theme === 'dark')
  root.dataset.theme = theme
  listeners.forEach((l) => l())
}

function subscribe(onChange: () => void) {
  listeners.add(onChange)
  const mq = window.matchMedia(MEDIA)
  // Follow the OS until the user has made a choice.
  const onMedia = () => {
    if (!readStored()) apply(resolve())
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === THEME_STORAGE_KEY) apply(resolve())
  }
  mq.addEventListener('change', onMedia)
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(onChange)
    mq.removeEventListener('change', onMedia)
    window.removeEventListener('storage', onStorage)
  }
}

const getSnapshot = (): Theme => (document.documentElement.classList.contains('dark') ? 'dark' : 'light')
const getServerSnapshot = (): Theme => 'dark'

/** Current theme plus setters. `setTheme` persists the choice; `resetTheme` goes back to following the OS. */
export function useTheme() {
  const theme = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)

  const setTheme = useCallback((next: Theme) => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next)
    } catch {}
    apply(next)
  }, [])

  const resetTheme = useCallback(() => {
    try {
      localStorage.removeItem(THEME_STORAGE_KEY)
    } catch {}
    apply(resolve())
  }, [])

  const toggleTheme = useCallback(() => setTheme(getSnapshot() === 'dark' ? 'light' : 'dark'), [setTheme])

  return { theme, setTheme, toggleTheme, resetTheme }
}

const SunIcon = () => (
  <svg width='15' height='15' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='2' strokeLinecap='round' aria-hidden='true'>
    <circle cx='12' cy='12' r='4' />
    <path d='M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4' />
  </svg>
)

const MoonIcon = () => (
  <svg width='15' height='15' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='2' strokeLinecap='round' strokeLinejoin='round' aria-hidden='true'>
    <path d='M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z' />
  </svg>
)

/** Square icon button that flips dark/light and persists the choice. */
export function ThemeToggle({ className }: { className?: string }) {
  const { theme, toggleTheme } = useTheme()
  const next = theme === 'dark' ? 'light' : 'dark'
  return (
    <button
      type='button'
      onClick={toggleTheme}
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      className={cn(
        'inline-grid size-8 place-items-center rounded-lg border border-line bg-surface text-fg transition-colors hover:bg-hover',
        className,
      )}
    >
      {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
    </button>
  )
}
