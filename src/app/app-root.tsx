'use client'

import type { PropsWithChildren } from 'react'
import dynamic from 'next/dynamic'
import { Splash } from './splash'

// The app renders in the browser only (see utils/client-only); the server sends the splash in its place.
const ClientOnly = dynamic(() => import('@/utils/client-only'), { ssr: false, loading: () => <Splash /> })

export function AppRoot({ children }: PropsWithChildren) {
  return <ClientOnly>{children}</ClientOnly>
}
