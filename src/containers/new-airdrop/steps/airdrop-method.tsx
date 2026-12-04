import React, { forwardRef, useImperativeHandle, useState } from 'react'
import { Checkbox, cn } from '@/ui'
import { ErrorNote, StepHeading } from '../components'
import { AirdropMethodType, type FormRef, type AirdropSettings } from '@/@types'

type Data = Pick<AirdropSettings, 'airdropMethod'>

const METHODS = [
  {
    value: AirdropMethodType.NftHolders,
    description: "You'll be asked to provide NFT Policy IDs, with optional trait, rank and whale points. We'll handle the snapshot.",
  },
  { value: AirdropMethodType.TokenHolders, description: "You'll be asked to provide Token Policy IDs, we'll handle the snapshot." },
  { value: AirdropMethodType.PoolDelegators, description: "You'll be asked to provide Stake Pool IDs, we'll handle the snapshot." },
  { value: AirdropMethodType.DrepDelegators, description: "You'll be asked to provide DRep IDs, we'll handle the snapshot." },
  { value: AirdropMethodType.CustomList, description: 'You already have a list of recipients, skip the snapshot.' },
]

interface AirdropMethodProps {
  defaultData: Data
}

export const AirdropMethod = forwardRef<FormRef<Data>, AirdropMethodProps>(({ defaultData }, ref) => {
  const [data, setData] = useState(defaultData)
  const [errors, setErrors] = useState({ message: '' })

  useImperativeHandle(ref, () => ({
    getData: () => data,
    validate: () => {
      const isOk = !!data.airdropMethod

      if (isOk) {
        setErrors({ message: '' })
        return Promise.resolve(true)
      } else {
        setErrors({ message: 'Please select an airdrop method' })
        return Promise.resolve(false)
      }
    },
  }))

  return (
    <>
      <StepHeading title='Airdrop Method' description='Choose how the recipients are picked.' />
      {!!errors.message && <ErrorNote message={errors.message} />}

      {METHODS.map(({ value, description }) => {
        const isSelected = data.airdropMethod === value

        return (
          <div
            key={value}
            className={cn(
              'flex w-full items-start gap-3 rounded-[10px] border p-4 transition-colors',
              isSelected ? 'border-accent bg-accent-soft' : 'border-line hover:bg-hover'
            )}
          >
            <Checkbox
              aria-label={`Select ${value}`}
              checked={isSelected}
              onChange={(e) => setData(() => ({ airdropMethod: e.target.checked ? value : AirdropMethodType.EMPTY }))}
            />
            <button
              type='button'
              aria-pressed={isSelected}
              className='flex flex-1 flex-col gap-0.5 text-left'
              onClick={() => setData(() => ({ airdropMethod: value }))}
            >
              <span className='font-semibold'>{value}</span>
              <span className='text-xs text-muted'>{description}</span>
            </button>
          </div>
        )
      })}
    </>
  )
})

AirdropMethod.displayName = AirdropMethod.name
