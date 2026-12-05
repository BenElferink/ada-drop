import type { SVGProps } from 'react'

const base = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const

export const CloseIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg width='14' height='14' viewBox='0 0 24 24' {...base} {...p}>
    <path d='M6 6l12 12M18 6 6 18' />
  </svg>
)

export const SearchIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg width='14' height='14' viewBox='0 0 24 24' {...base} {...p}>
    <circle cx='11' cy='11' r='7' />
    <path d='m20 20-3.5-3.5' />
  </svg>
)

export const WarnIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg width='16' height='16' viewBox='0 0 24 24' {...base} {...p}>
    <path d='M12 3 2 20h20L12 3zM12 10v4M12 17h.01' />
  </svg>
)

export const InfoIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg width='16' height='16' viewBox='0 0 24 24' {...base} {...p}>
    <circle cx='12' cy='12' r='9' />
    <path d='M12 11v5M12 8h.01' />
  </svg>
)

export const CheckIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg width='16' height='16' viewBox='0 0 24 24' {...base} {...p}>
    <path d='m5 12 5 5 9-10' />
  </svg>
)

export const UploadIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg width='20' height='20' viewBox='0 0 24 24' {...base} {...p}>
    <path d='M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3' />
  </svg>
)
