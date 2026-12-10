import './globals.css'
import type { PropsWithChildren } from 'react'
import type { Metadata, Viewport } from 'next'
import { fontVariables } from '@/ui/fonts'
import { themeInitScript } from '@/ui/theme-init'
import { AppRoot } from './app-root'
import {
  AUTHOR,
  INDEXABLE,
  SITE_DESCRIPTION,
  SITE_KEYWORDS,
  SITE_NAME,
  SITE_TITLE,
  SITE_URL,
  STRUCTURED_DATA,
  THEME_BG,
  X_HANDLE,
} from './site'

// Icons, the share image and the manifest come from the file conventions next to this layout
// (icon.svg, apple-icon.tsx, opengraph-image.tsx, twitter-image.tsx, manifest.ts).
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: SITE_TITLE, template: `%s · ${SITE_NAME}` },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  keywords: SITE_KEYWORDS,
  authors: [AUTHOR],
  creator: AUTHOR.name,
  category: 'finance',
  alternates: { canonical: '/' },
  openGraph: {
    type: 'website',
    url: '/',
    siteName: SITE_NAME,
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    locale: 'en_US',
  },
  twitter: { card: 'summary_large_image', site: X_HANDLE, title: SITE_TITLE, description: SITE_DESCRIPTION },
  robots: INDEXABLE
    ? { index: true, follow: true, googleBot: { index: true, follow: true, 'max-image-preview': 'large', 'max-snippet': -1 } }
    : { index: false, follow: false },
  // amounts, hashes and stake keys are not phone numbers
  formatDetection: { telephone: false, address: false, email: false },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: THEME_BG.light },
    { media: '(prefers-color-scheme: dark)', color: THEME_BG.dark },
  ],
}

// `<` can't end the script early: JSON.stringify leaves it as is, so escape it.
const structuredData = JSON.stringify(STRUCTURED_DATA).replace(/</g, '\\u003c')

export default function RootLayout({ children }: PropsWithChildren) {
  return (
    <html lang='en' className={fontVariables} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
        <script type='application/ld+json' dangerouslySetInnerHTML={{ __html: structuredData }} />
      </head>
      <body suppressHydrationWarning style={{ margin: 0, padding: 0 }}>
        <AppRoot>{children}</AppRoot>
      </body>
    </html>
  )
}
