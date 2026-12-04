'use client'

import type { AirdropMonthCount } from '@/@types'
import { DiscordIcon, GitHubIcon, XIcon } from '@/icons/social'
import { Select, cn } from '@/ui'
import { monthLabel, totalCount } from './format'

interface Props {
  months: AirdropMonthCount[]
  value: string
  onChange: (month: string) => void
}

const SOCIALS = [
  { label: 'X', Icon: XIcon, href: 'https://x.com/intent/follow?screen_name=CardanoAirdrops' },
  { label: 'Discord', Icon: DiscordIcon, href: 'https://discord.gg/H72xVv7fHd' },
  { label: 'GitHub', Icon: GitHubIcon, href: 'https://github.com/BenElferink/ada-drop' },
]

export const MonthNav = ({ months, value, onChange }: Props) => {
  const max = Math.max(1, ...months.map((m) => m.count))
  const options = [{ month: '', label: 'All time', count: totalCount(months) }, ...months.map((m) => ({ ...m, label: monthLabel(m.month) }))]

  return (
    <nav aria-label='Months' className='flex w-[228px] shrink-0 flex-col border-r! border-line max-md:hidden'>
      <div className='min-h-0 flex-1 overflow-y-auto px-2.5 py-3.5'>
        <p className='px-2.5! pt-1! pb-2! text-2xs tracking-wider text-muted uppercase'>Active months · {months.length}</p>
        <ul className='flex flex-col gap-0.5'>
          {options.map((o) => {
            const on = o.month === value
            return (
              <li key={o.month || 'all'}>
                <button
                  type='button'
                  aria-pressed={on}
                  onClick={() => onChange(o.month)}
                  className={cn('flex h-[30px] w-full items-center gap-2 rounded-md px-2.5!', on ? 'bg-surface-2 text-fg' : 'text-muted hover:bg-hover')}
                >
                  <span className='flex-1 text-left'>{o.label}</span>
                  {o.month && (
                    <span aria-hidden='true' className={cn('h-1 rounded', on ? 'bg-accent' : 'bg-line')} style={{ width: Math.max(3, (o.count / max) * 52) }} />
                  )}
                  <span className='min-w-6 text-right font-mono text-xs text-muted'>{o.count}</span>
                </button>
              </li>
            )
          })}
        </ul>
      </div>
      <div className='flex gap-1 border-t! border-line px-3! py-1.5! text-muted'>
        {SOCIALS.map((s) => (
          <a key={s.label} href={s.href} target='_blank' rel='noopener noreferrer' aria-label={s.label} title={s.label} className='grid size-8 place-items-center rounded-md hover:bg-hover hover:text-fg'>
            <s.Icon />
          </a>
        ))}
      </div>
    </nav>
  )
}

export const MonthSelect = ({ months, value, onChange }: Props) => (
  <Select
    aria-label='Month'
    dense
    className='w-44! md:hidden'
    value={value}
    onChange={(e) => onChange(e.target.value)}
    options={[
      { value: '', label: `All time (${totalCount(months)})` },
      ...months.map((m) => ({ value: m.month, label: `${monthLabel(m.month)} (${m.count})` })),
    ]}
  />
)
