import React, { forwardRef, type ReactNode, useId, useImperativeHandle, useState } from 'react'
import { cn } from '@/ui'
import { ErrorNote, StepHeading } from '../components'
import { AirdropMethodType, type FormRef, type AirdropSettings } from '@/@types'
import type { KnownSetup } from '../helpers/known-setup'

type Data = Pick<AirdropSettings, 'airdropMethod' | 'knownSetup'>

type Method = Exclude<AirdropMethodType, AirdropMethodType.EMPTY>

// Line drawings in the theme's accent: soft fills, accent strokes. Decorative; the card's title names it.
const Visual = ({ children }: { children: ReactNode }) => (
  <svg
    viewBox='0 0 160 88'
    width='160'
    height='88'
    fill='none'
    strokeWidth='2'
    strokeLinecap='round'
    strokeLinejoin='round'
    aria-hidden='true'
    className='h-auto max-w-full stroke-accent'
  >
    {children}
  </svg>
)

const HoldersVisual = () => (
  <Visual>
    {/* an NFT card */}
    <rect x='34' y='12' width='46' height='60' rx='6' className='fill-accent-soft' />
    <circle cx='50' cy='32' r='6' />
    <path d='m40 60 13-14 9 9 6-6 8 11' />
    {/* coins stacked in front */}
    <ellipse cx='104' cy='62' rx='22' ry='8' className='fill-surface' />
    <path d='M82 62v-8M126 62v-8' />
    <ellipse cx='104' cy='54' rx='22' ry='8' className='fill-surface' />
    <path d='M82 54v-8M126 54v-8' />
    <ellipse cx='104' cy='46' rx='22' ry='8' className='fill-accent-soft' />
    <path d='m100 50 4-9 4 9M101.5 47h5' />
  </Visual>
)

const PoolVisual = () => (
  <Visual>
    {/* wallets delegating to one pool */}
    <rect x='60' y='28' width='40' height='32' rx='6' className='fill-accent-soft' />
    <path d='M68 38h24M68 44h24M68 50h14' />
    <circle cx='22' cy='20' r='9' className='fill-surface' />
    <circle cx='22' cy='68' r='9' className='fill-surface' />
    <circle cx='138' cy='20' r='9' className='fill-surface' />
    <circle cx='138' cy='68' r='9' className='fill-surface' />
    <path d='m31 24 27 12M31 64l27-12M129 24l-27 12M129 64l-27-12' strokeDasharray='3 4' />
  </Visual>
)

const DrepVisual = () => (
  <Visual>
    {/* a ballot dropping into a box */}
    <rect x='62' y='8' width='36' height='40' rx='4' className='fill-surface' />
    <path d='m71 28 6 6 12-13' />
    <path d='M42 46h76l8 32H34z' className='fill-accent-soft' />
    <path d='M58 54h44' strokeWidth='3' />
    <circle cx='20' cy='70' r='7' className='fill-surface' />
    <circle cx='140' cy='70' r='7' className='fill-surface' />
    <path d='M27 68h6M133 68h-6' strokeDasharray='2 3' />
  </Visual>
)

const CustomListVisual = () => (
  <Visual>
    {/* a spreadsheet of recipients and amounts */}
    <rect x='30' y='10' width='100' height='68' rx='6' className='fill-surface' />
    <path d='M30 26h100' />
    <rect x='30' y='10' width='100' height='16' rx='6' className='fill-accent-soft' />
    <path d='M92 10v68' />
    <path d='M40 38h40M40 50h34M40 62h44M102 38h18M106 50h14M100 62h20' />
  </Visual>
)

const METHODS: { value: Method; description: string; visual: ReactNode }[] = [
  {
    value: AirdropMethodType.Holders,
    description: 'Pay the holders of NFT collections or tokens by Policy ID, with optional trait, rank and whale points.',
    visual: <HoldersVisual />,
  },
  {
    value: AirdropMethodType.PoolDelegators,
    description: 'Pay the wallets delegating to your stake pools, by how much ADA they delegate.',
    visual: <PoolVisual />,
  },
  {
    value: AirdropMethodType.DrepDelegators,
    description: 'Pay the wallets delegating their vote to your DReps, by how much ADA they delegate.',
    visual: <DrepVisual />,
  },
  {
    value: AirdropMethodType.CustomList,
    description: 'You already have a list of recipients: upload it and skip the snapshot.',
    visual: <CustomListVisual />,
  },
]

interface AirdropMethodProps {
  defaultData: Data
  /** A card was clicked (or Enter/Space on it): start that method's flow. */
  onPick: (method: Method) => void
  /** The connected wallet's own setup (#187): shown above the methods only when there is one. */
  knownSetup?: KnownSetup
  /** The known setup's card was clicked: start Holders with its settings. */
  onPickKnown?: () => void
}

// the button's own Enter press clicks it; keep it from also reaching the modal's "Next" key handler
const keepEnter = (e: React.KeyboardEvent) => {
  if (e.key === 'Enter') e.stopPropagation()
}

/** The known wallet's own setup: static accent styling (no motion in this modal), its icon, name and a badge. */
const KnownSetupCard = ({ known, isSelected, onPick }: { known: KnownSetup; isSelected: boolean; onPick: () => void }) => {
  const id = useId()

  return (
    <button
      type='button'
      aria-current={isSelected ? 'true' : undefined}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      autoFocus={isSelected}
      onClick={onPick}
      onKeyDown={keepEnter}
      data-id='known-setup'
      className={cn(
        'flex items-center gap-4 rounded-[12px] border-2 border-accent bg-accent-soft p-4 text-left sm:col-span-2',
        isSelected && 'ring-2 ring-accent ring-offset-2 ring-offset-surface'
      )}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={known.icon} alt='' className='size-12 shrink-0 rounded-full border border-line bg-surface object-cover' />
      <span className='flex min-w-0 flex-col gap-1'>
        <span className='flex flex-wrap items-center gap-2'>
          <span id={`${id}-title`} className='font-semibold'>
            {known.name} setup
          </span>
          <span className='rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-on-accent'>Your wallet</span>
        </span>
        <span id={`${id}-description`} className='text-xs text-muted'>
          {AirdropMethodType.Holders} of your policy, with its CSWAP LP farmers included. {known.description} Every field stays editable.
        </span>
      </span>
    </button>
  )
}

export const AirdropMethod = forwardRef<FormRef<Data>, AirdropMethodProps>(({ defaultData, onPick, knownSetup, onPickKnown }, ref) => {
  const [data] = useState(defaultData)
  const [errors, setErrors] = useState({ message: '' })
  const id = useId()

  // "Next" still works after Back: it continues with the method picked before.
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

      <div className='grid w-full grid-cols-1 gap-3 sm:grid-cols-2'>
        {!!knownSetup && !!onPickKnown && <KnownSetupCard known={knownSetup} isSelected={!!data.knownSetup} onPick={onPickKnown} />}

        {METHODS.map(({ value, description, visual }, idx) => {
          const isSelected = data.airdropMethod === value && !data.knownSetup

          return (
            <button
              key={value}
              type='button'
              aria-current={isSelected ? 'true' : undefined}
              aria-labelledby={`${id}-${idx}-title`}
              aria-describedby={`${id}-${idx}-description`}
              autoFocus={isSelected}
              onClick={() => onPick(value)}
              onKeyDown={keepEnter}
              className={cn(
                'flex flex-col gap-3 rounded-[12px] border p-4 text-left transition-colors',
                isSelected ? 'border-accent bg-accent-soft' : 'border-line hover:border-accent hover:bg-hover'
              )}
            >
              <span className='grid h-28 place-items-center rounded-[8px] border border-line bg-surface-2 max-sm:h-24'>{visual}</span>
              <span className='flex flex-col gap-0.5'>
                <span id={`${id}-${idx}-title`} className='font-semibold'>
                  {value}
                </span>
                <span id={`${id}-${idx}-description`} className='text-xs text-muted'>
                  {description}
                </span>
              </span>
            </button>
          )
        })}
      </div>
    </>
  )
})

AirdropMethod.displayName = AirdropMethod.name
