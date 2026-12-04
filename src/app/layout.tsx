'use client'

import '@xyflow/react/dist/style.css'
import './globals.css'
import React, { type PropsWithChildren } from 'react'
import dynamic from 'next/dynamic'
import { TITLE } from '@/constants'
import { FontLinks } from '@/ui/fonts'
import { themeInitScript } from '@/ui/theme'

const ThemeProvider = dynamic(() => import('@/utils/theme-provider'), { ssr: false })

function Layout({ children }: PropsWithChildren) {
  return (
    <html lang='en' suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
        <FontLinks />
        <link rel='manifest' href='/manifest.json' />
        <link rel='icon' href='/assets/cardano.svg' type='image/svg' />
        <meta name='viewport' content='width=device-width, initial-scale=1' />
        <meta name='author' content='Ben Elferink' />
        <meta name='keywords' content='cardano, ada, blockchain, airdrop, tool, coin, token, nft, web3' />
        <meta name='description' content='Airdrop tool for the Cardano Blockchain' />
        <title>{TITLE}</title>
      </head>
      <body suppressHydrationWarning={true} style={{ margin: 0, padding: 0 }}>
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  )
}

export default Layout
