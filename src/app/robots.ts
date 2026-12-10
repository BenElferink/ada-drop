import type { MetadataRoute } from 'next'
import { INDEXABLE, SITE_URL } from './site'

export default function robots(): MetadataRoute.Robots {
  if (!INDEXABLE) return { rules: { userAgent: '*', disallow: '/' } }
  return {
    // /api serves data, not pages; /ui is the component gallery (404 in production)
    rules: { userAgent: '*', allow: '/', disallow: ['/api/', '/ui'] },
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  }
}
