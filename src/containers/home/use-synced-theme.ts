'use client'

import { useEffect } from 'react'
import { useDarkMode } from '@odigos/ui-kit/store/useDarkMode'
import { useTheme } from '@/ui'

/**
 * Two theme systems run side by side until #69: `useTheme` (Console, `.dark` on <html>) is the source of truth,
 * and the legacy `useDarkMode` store, which the not-yet-restyled popups read, follows it.
 * #69 can delete this file together with the legacy store.
 */
export const useSyncedTheme = () => {
  const { theme } = useTheme()
  const setDarkMode = useDarkMode((s) => s.setDarkMode)

  useEffect(() => setDarkMode(theme === 'dark'), [theme, setDarkMode])
}
