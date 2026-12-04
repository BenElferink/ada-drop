'use client'

import { useEffect } from 'react'
import { useHomeSelection } from '../selection'
import { readSelection, writeSelection } from './lib'

/** Keeps `?airdrop=<id>&tx=<hash>` and the open inspector in step, so the view survives reload and can be shared. */
export const useUrlSelection = () => {
  useEffect(() => {
    const { airdrop, tx } = readSelection(window.location.search)
    if (airdrop) useHomeSelection.getState().open(airdrop, tx)

    return useHomeSelection.subscribe(({ openId, tx }) => {
      const { pathname, search, hash } = window.location
      const next = writeSelection(search, { airdrop: openId, tx })
      if (next !== search) window.history.replaceState(null, '', `${pathname}${next}${hash}`)
    })
  }, [])
}
