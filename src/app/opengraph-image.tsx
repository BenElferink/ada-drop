import { ImageResponse } from 'next/og'
import { CARDANO_LOGO_PATH, CARDANO_LOGO_VIEWBOX } from '@/icons/cardano-logo-path'
import { LIGHT_ADA_COLOR } from '@/constants/common'
import { ogFonts } from './og-fonts'
import { SITE_NAME, SITE_TAGLINE, THEME_BG } from './site'

// The link preview for X, Discord, Telegram, Slack and search results: built once at build time.
export const alt = `${SITE_NAME}: ${SITE_TAGLINE}`
export const size = { width: 1200, height: 630 }
export const contentType = 'image/png'

const FG = '#ededed'
const MUTED = '#a1a1a1'
const ACCENT = '#f5a524'

const AUDIENCES = 'Token & NFT holders · Stake pool & DRep delegators · Custom lists'
const DOMAIN = 'adadrop.app'
const FOOTNOTE = 'Non-custodial · ADA or any native token'

export default async function OpengraphImage() {
  const fonts = await ogFonts({ regular: AUDIENCES + FOOTNOTE, bold: SITE_NAME + SITE_TAGLINE + DOMAIN })
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '72px 80px',
          background: THEME_BG.dark,
          backgroundImage: `radial-gradient(circle at 88% 12%, rgba(245, 165, 36, 0.16), transparent 45%)`,
          color: FG,
          fontFamily: 'Geist, Inter Tight',
          borderTop: `6px solid ${ACCENT}`,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 28 }}>
          <svg width={96} height={96} viewBox={CARDANO_LOGO_VIEWBOX}>
            <path fill={LIGHT_ADA_COLOR} d={CARDANO_LOGO_PATH} />
          </svg>
          <div style={{ fontSize: 72, fontWeight: 700, letterSpacing: -1 }}>{SITE_NAME}</div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div style={{ fontSize: 60, fontWeight: 700, lineHeight: 1.1, letterSpacing: -1 }}>{SITE_TAGLINE}</div>
          <div style={{ fontSize: 30, color: MUTED }}>{AUDIENCES}</div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 28 }}>
          <div style={{ color: ACCENT, fontWeight: 700 }}>{DOMAIN}</div>
          <div style={{ color: MUTED }}>{FOOTNOTE}</div>
        </div>
      </div>
    ),
    { ...size, fonts }
  )
}
