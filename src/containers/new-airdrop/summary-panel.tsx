import React, { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { SummaryRow } from '@/ui'

/**
 * The modal's scrolling body plus a right-hand summary column. A step fills the column with <Summary>,
 * so the figures it shows come straight from that step's own state. Empty, the column is hidden.
 * On narrow screens the column stacks under the body and both scroll together.
 */
const SlotContext = createContext<HTMLElement | null>(null)

export const SummaryLayout = ({ children }: { children: ReactNode }) => {
  const [slot, setSlot] = useState<HTMLElement | null>(null)

  return (
    <SlotContext.Provider value={slot}>
      <div className='flex min-h-0 flex-1 max-md:flex-col max-md:overflow-y-auto'>
        <div className='min-h-0 flex-1 overflow-y-auto px-6 py-5 max-sm:px-4 max-md:flex-none max-md:overflow-visible'>{children}</div>
        <aside
          ref={setSlot}
          aria-label='Summary'
          className='flex w-[300px] shrink-0 flex-col gap-3.5 border-l border-line bg-surface-2 px-5 py-[22px] empty:hidden max-md:w-full max-md:border-t max-md:border-l-0 md:overflow-y-auto'
        />
      </div>
    </SlotContext.Provider>
  )
}

/** Renders its children into the summary column. */
export const Summary = ({ children }: { children: ReactNode }) => {
  const slot = useContext(SlotContext)
  return slot ? createPortal(children, slot) : null
}

interface SummaryPanelProps {
  rows: { label: string; value: ReactNode }[]
  total: ReactNode
  /** Small muted line under the total. */
  totalHint?: ReactNode
  note?: ReactNode
}

export const SummaryPanel = ({ rows, total, totalHint, note }: SummaryPanelProps) => (
  <>
    <span className='text-2xs tracking-[0.06em] text-muted uppercase'>Summary</span>
    {rows.map(({ label, value }) => (
      <SummaryRow key={label} label={label} value={value} className='min-w-0 [&>span:last-child]:break-all' />
    ))}
    <div className='flex items-baseline justify-between gap-3 pt-1'>
      <span className='font-semibold'>Total</span>
      <span className='text-right font-mono text-[15px] font-medium'>{total}</span>
    </div>
    {totalHint && <span className='-mt-2.5 text-right text-xs text-muted'>{totalHint}</span>}
    <span className='flex-1' />
    {note && <div className='rounded-[9px] border border-line bg-surface px-3 py-2.5 text-xs leading-normal text-muted'>{note}</div>}
  </>
)

/**
 * The modal footer's step slot. The modal renders the slot element between Cancel and Back / Next,
 * and hides Next / Finish while a step holds it.
 */
interface FooterSlot {
  slot: HTMLElement | null
  holdNext: (hold: boolean) => void
}
const FooterContext = createContext<FooterSlot>({ slot: null, holdNext: () => {} })

export const FooterSlotProvider = FooterContext.Provider

/** Renders a step's own action into the modal footer; `holdNext` hides the modal's Next / Finish meanwhile. */
export const FooterAction = ({ children, holdNext }: { children: ReactNode; holdNext: boolean }) => {
  const { slot, holdNext: setHold } = useContext(FooterContext)
  // layout effect: Next / Finish never flashes before the step takes the footer
  useLayoutEffect(() => {
    setHold(holdNext)
    return () => setHold(false)
  }, [holdNext, setHold])
  return slot ? createPortal(children, slot) : null
}
