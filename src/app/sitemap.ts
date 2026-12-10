import type { MetadataRoute } from 'next'
import { SITE_URL } from './site'

// One page: the airdrop history and the New Airdrop flow both live on the home page.
export default function sitemap(): MetadataRoute.Sitemap {
  return [{ url: SITE_URL, lastModified: new Date(), changeFrequency: 'daily', priority: 1 }]
}
