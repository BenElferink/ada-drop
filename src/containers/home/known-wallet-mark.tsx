'use client'

import type { ComponentProps } from 'react'
import { Tooltip } from '@/ui'
import { findKnownWallet } from './known-wallet'

/** A known creator's icon, with their name and description on hover or focus. Nothing for other stake keys. */
export const KnownWalletMark = ({ stakeKey, side }: { stakeKey: string; side?: ComponentProps<typeof Tooltip>['side'] }) => {
  const known = findKnownWallet(stakeKey)
  if (!known) return null

  return (
    <Tooltip
      side={side}
      content={
        <span className='block w-48 text-left font-sans whitespace-normal'>
          <span className='block font-semibold'>{known.name}</span>
          <span className='block text-muted'>{known.description}</span>
        </span>
      }
    >
      <button type='button' className='pointer-events-auto flex size-4 shrink-0 rounded-full'>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={known.icon} alt={known.name} className='size-4 rounded-full object-cover' />
      </button>
    </Tooltip>
  )
}
