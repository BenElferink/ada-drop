import { CARDANO_LOGO_PATH, CARDANO_LOGO_VIEWBOX } from '@/icons/cardano-logo-path'
import { LIGHT_ADA_COLOR } from '@/constants/common'
import { SITE_NAME, SITE_TAGLINE } from './site'

/**
 * The server-rendered page until the browser-only app has loaded: the site's name and what it does, so the
 * first paint isn't blank and crawlers that don't run JavaScript still see what the page is.
 */
export function Splash() {
  return (
    <div className='console grid min-h-dvh place-items-center px-6'>
      <div className='flex flex-col items-center gap-3 text-center'>
        <svg width={48} height={48} viewBox={CARDANO_LOGO_VIEWBOX} aria-hidden='true'>
          <path fill={LIGHT_ADA_COLOR} d={CARDANO_LOGO_PATH} />
        </svg>
        <h1 className='text-lg font-semibold'>{SITE_NAME}</h1>
        <p className='text-muted'>{SITE_TAGLINE}</p>
        <noscript>
          <p className='text-muted'>ADA Drop needs JavaScript and a Cardano wallet browser extension.</p>
        </noscript>
      </div>
    </div>
  )
}
