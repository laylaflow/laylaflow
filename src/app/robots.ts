import type { MetadataRoute } from 'next'
import { SITE } from '@/lib/site-config'

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/', disallow: ['/app', '/api/', '/auth/', '/f/', '/c/', '/o/'] },
    sitemap: `${SITE.url}/sitemap.xml`,
  }
}
