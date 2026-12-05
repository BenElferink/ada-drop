'use client'

import { useEffect, useState } from 'react'
import adaHandle from '@/utils/ada-handle'

interface Search {
  /** What to send as `q=`. */
  q: string
  ready: boolean
  /** Why a $handle search can't run. */
  problem: string
}

const IDLE: Search = { q: '', ready: true, problem: '' }

/** Debounced search text; a `$handle` is resolved to its holder's stake key first. */
export const useSearch = (input: string): Search => {
  const term = input.trim()
  const [state, setState] = useState<Search & { term: string }>({ ...IDLE, term: '' })

  useEffect(() => {
    let stale = false
    const done = (next: Search) => !stale && setState({ ...next, term })

    const timer = setTimeout(
      async () => {
        if (!term.startsWith('$')) return done({ ...IDLE, q: term })

        try {
          const { holder } = await adaHandle.resolveHolderFromHandle(term.toLowerCase())
          if (holder.startsWith('stake')) done({ ...IDLE, q: holder })
          else done({ q: '', ready: false, problem: `No wallet found for ${term}` })
        } catch (error) {
          console.error(error)
          done({ q: '', ready: false, problem: `Could not look up ${term}` })
        }
      },
      term ? 250 : 0
    )

    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [term])

  return state.term === term ? state : { q: '', ready: false, problem: '' }
}
