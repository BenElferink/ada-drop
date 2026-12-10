import { TITLE } from '@/constants/common'

// What search engines, link previews and the web app manifest say about the site.

export const SITE_URL = 'https://adadrop.app'
export const SITE_NAME = TITLE
/** Plain-text names people search for: "₳D₳" is how the site writes it, not how anyone types it. */
export const SITE_ALT_NAMES = ['ADA Drop', 'ADADrop']
export const SITE_TAGLINE = 'The source-available airdrop tool for Cardano'
export const SITE_TITLE = `${SITE_NAME} · Cardano airdrop tool`
export const SITE_DESCRIPTION =
  'ADA Drop is the source-available airdrop tool for Cardano. Snapshot NFT and token holders, stake pool or DRep delegators, or upload your own list, then pay ADA or any native token straight from your wallet in a few signed transactions.'
export const SITE_KEYWORDS = [
  'Cardano airdrop',
  'ADA airdrop',
  'Cardano airdrop tool',
  'ADA Drop',
  'NFT airdrop',
  'native token airdrop',
  'token holder snapshot',
  'stake pool delegators',
  'DRep delegators',
  'Cardano',
  'ADA',
]
export const X_HANDLE = '@BadFoxMC'
export const REPOSITORY_URL = 'https://github.com/BenElferink/ada-drop'
/** View-only: the code is public to read and audit, and ADA Drop is used at SITE_URL. */
export const LICENSE_URL = `${REPOSITORY_URL}/blob/main/LICENSE`
export const AUTHOR = { name: 'Ben Elferink', url: 'https://github.com/BenElferink' }

/** Page backgrounds of the light and dark themes (`--c-bg` in globals.css). */
export const THEME_BG = { light: '#fafaf9', dark: '#0a0a0a' }

/**
 * Vercel Previews and local builds stay out of search results; only production is indexed. Set at build time.
 * Off Vercel (no VERCEL_ENV), a build counts as production.
 */
export const INDEXABLE = (process.env.VERCEL_ENV ?? 'production') === 'production'

/** schema.org data for search engines: the site's name (and the names people type), and what the app does. */
export const STRUCTURED_DATA = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'WebSite',
      '@id': `${SITE_URL}/#website`,
      url: SITE_URL,
      name: SITE_NAME,
      alternateName: SITE_ALT_NAMES,
      description: SITE_DESCRIPTION,
      inLanguage: 'en',
    },
    {
      '@type': 'WebApplication',
      '@id': `${SITE_URL}/#app`,
      url: SITE_URL,
      name: SITE_NAME,
      alternateName: SITE_ALT_NAMES,
      description: SITE_DESCRIPTION,
      applicationCategory: 'FinanceApplication',
      operatingSystem: 'Any',
      browserRequirements: 'Requires JavaScript and a CIP-30 Cardano wallet',
      featureList: [
        'Airdrop to NFT and token holders of one or more policies',
        'Airdrop to stake pool delegators',
        'Airdrop to DRep delegators',
        'Airdrop to a custom spreadsheet list',
        'Weighted policies and NFT trait, rank and whale bonuses',
        'Pay ADA or any Cardano native token',
        'Non-custodial: every transaction is signed in your own wallet',
        'Public airdrop history',
      ],
      author: { '@type': 'Person', ...AUTHOR },
      license: LICENSE_URL,
      isPartOf: { '@id': `${SITE_URL}/#website` },
      sameAs: [REPOSITORY_URL],
    },
  ],
}
