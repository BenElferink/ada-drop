import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { Gallery } from './gallery'

// Component gallery for review: local dev and Vercel Preview only, never production.
export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'UI kit', robots: { index: false, follow: false } }

export default async function UiPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  if (process.env.VERCEL_ENV === 'production') notFound()
  const { view } = await searchParams
  return <Gallery initialView={view === 'both' ? 'both' : 'theme'} />
}
