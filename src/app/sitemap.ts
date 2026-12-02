import type { MetadataRoute } from 'next'
import { SITE } from '@/lib/site-config'

export default function sitemap(): MetadataRoute.Sitemap {
  const pages: Array<[string, number]> = [['/', 1], ['/pricing', 0.8], ['/templates', 0.7], ['/builders', 0.6], ['/invest', 0.5], ['/legal/terms', 0.3], ['/legal/privacy', 0.3], ['/legal/cookies', 0.3], ['/security', 0.5], ['/connect', 0.5], ['/changelog', 0.4], ['/status', 0.2]]
  return pages.map(([path, priority]) => ({ url: `${SITE.url}${path}`, priority }))
}
