import type { HTMLAttributes, TdHTMLAttributes, ThHTMLAttributes } from 'react'
import { cn } from './cn'

/** Dense data table. Wrap rows in <THead>/<tbody>; it scrolls horizontally on narrow screens. */
export function Table({ className, minWidth, ...rest }: HTMLAttributes<HTMLTableElement> & { minWidth?: number }) {
  return (
    <div className='w-full overflow-x-auto'>
      <table style={minWidth ? { minWidth } : undefined} className={cn('w-full border-collapse text-left', className)} {...rest} />
    </div>
  )
}

export function THead({ className, ...rest }: HTMLAttributes<HTMLTableSectionElement>) {
  return <thead className={cn('text-2xs tracking-[0.04em] text-muted uppercase', className)} {...rest} />
}

type Cell = { numeric?: boolean; className?: string }

export function TH({ numeric, className, ...rest }: ThHTMLAttributes<HTMLTableCellElement> & Cell) {
  return (
    <th
      scope='col'
      className={cn('h-8 border-b border-line px-3 font-normal first:pl-5 last:pr-5', numeric ? 'text-right' : 'text-left', className)}
      {...rest}
    />
  )
}

export function TR({ selected, interactive, className, ...rest }: HTMLAttributes<HTMLTableRowElement> & { selected?: boolean; interactive?: boolean }) {
  return (
    <tr
      aria-selected={selected}
      className={cn(
        'transition-colors',
        interactive && 'cursor-pointer hover:bg-hover',
        selected && 'bg-sel [&>td:first-child]:shadow-[inset_2px_0_0_var(--c-accent)]',
        className,
      )}
      {...rest}
    />
  )
}

/** `numeric` right-aligns in mono; `mono` for keys and hashes; `muted` for secondary columns. */
export function TD({ numeric, mono, muted, className, ...rest }: TdHTMLAttributes<HTMLTableCellElement> & Cell & { mono?: boolean; muted?: boolean }) {
  return (
    <td
      className={cn(
        'h-11 border-b border-line px-3 first:pl-5 last:pr-5',
        numeric && 'text-right font-mono',
        mono && 'font-mono text-xs',
        muted && 'text-muted',
        className,
      )}
      {...rest}
    />
  )
}
