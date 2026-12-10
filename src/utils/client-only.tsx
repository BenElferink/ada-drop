'use client'

import React, { type FC, type PropsWithChildren } from 'react'

/**
 * Loaded with `dynamic(..., { ssr: false })` by the root layout (src/app/app-root.tsx), so the app renders in the
 * browser only: the wallet hooks and the theme expect a browser on their first render.
 */
const ClientOnly: FC<PropsWithChildren> = ({ children }) => <>{children}</>

export default ClientOnly
