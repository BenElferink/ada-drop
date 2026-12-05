'use client'

import React, { type FC, type PropsWithChildren } from 'react'

/**
 * Loaded with `dynamic(..., { ssr: false })` from the root layout, so the app renders in the browser only.
 * Until #69 the legacy UI kit's theme provider did this; the wallet hooks and the theme still expect it.
 */
const ClientOnly: FC<PropsWithChildren> = ({ children }) => <>{children}</>

export default ClientOnly
