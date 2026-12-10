import { ImageResponse } from 'next/og'
import { CARDANO_LOGO_PATH, CARDANO_LOGO_VIEWBOX } from '@/icons/cardano-logo-path'
import { LIGHT_ADA_COLOR } from '@/constants/common'
import { THEME_BG } from './site'

// Home-screen icon for iOS (which ignores SVG icons): the logo on the dark page background.
export const size = { width: 180, height: 180 }
export const contentType = 'image/png'

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: THEME_BG.dark }}>
        <svg width={132} height={132} viewBox={CARDANO_LOGO_VIEWBOX}>
          <path fill={LIGHT_ADA_COLOR} d={CARDANO_LOGO_PATH} />
        </svg>
      </div>
    ),
    size
  )
}
