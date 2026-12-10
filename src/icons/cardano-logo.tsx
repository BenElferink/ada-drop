import React, { type FC, type MouseEventHandler } from 'react'
import { LIGHT_ADA_COLOR } from '@/constants'
import { useTheme } from '@/ui'
import { CARDANO_LOGO_PATH, CARDANO_LOGO_VIEWBOX } from './cardano-logo-path'

// Kept from the legacy UI for the Console header (#90). The removed UI kit's theme and dark-mode store are
// replaced by the Console theme; the light-mode colour is the kit's `majestic_blue`.
const DARK_ADA_COLOR = '#444AD9'

type SVG = FC<{
  size?: number
  fill?: string
  rotate?: number
  onClick?: MouseEventHandler<SVGSVGElement>
}>

export const CardanoLogo: SVG = ({ size = 16, fill: f, rotate = 0, onClick }) => {
  const darkMode = useTheme().theme === 'dark'

  const darkColor = DARK_ADA_COLOR
  const fill = f || (darkMode ? LIGHT_ADA_COLOR : darkColor)

  return (
    <svg
      width={size}
      height={size}
      viewBox={CARDANO_LOGO_VIEWBOX}
      xmlns='http://www.w3.org/2000/svg'
      style={{ transform: `rotate(${rotate}deg)` }}
      onClick={onClick}
    >
      <path
        fill={fill}
        d={CARDANO_LOGO_PATH}
      />
    </svg>
  )
}
