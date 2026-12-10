import { Geist, Geist_Mono } from 'next/font/google'

/*
 * Geist + Geist Mono for the Console UI, self-hosted by next/font: downloaded at build time and served
 * from this site, so the first paint waits on no third-party stylesheet, and a metric-matched fallback
 * keeps the layout from shifting while they load. globals.css maps `font-sans` / `font-mono` to them.
 * Put `fontVariables` on <html>.
 */
const sans = Geist({ subsets: ['latin'], variable: '--font-geist', display: 'swap' })
const mono = Geist_Mono({ subsets: ['latin'], variable: '--font-geist-mono', display: 'swap' })

export const fontVariables = `${sans.variable} ${mono.variable}`
