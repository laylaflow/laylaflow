import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import sitemap from '@/app/sitemap'
import robots from '@/app/robots'
import { LEGAL_DOCS } from '@/lib/legal-content'
import { PLAN_LIMITS } from '@/lib/plan-limit-table'
import { PLAN_LIMITS as ENFORCED } from '@/lib/plan-limits'

describe('public site', () => {
  test('sitemap lists the public pages and never the app or APIs', () => {
    const urls = sitemap().map(e => new URL(e.url).pathname)
    expect(urls).toEqual(expect.arrayContaining(['/', '/pricing', '/templates', '/legal/terms', '/legal/privacy', '/legal/cookies']))
    expect(urls.some(u => u.startsWith('/app') || u.startsWith('/api'))).toBe(false)
  })
  test('robots keeps crawlers out of the app, API, auth and form pages', () => {
    const rule = robots().rules as { disallow: string[] }
    for (const p of ['/app', '/api/', '/auth/', '/f/']) expect(rule.disallow).toContain(p)
  })
  test('the pricing table is the same object the product enforces', () => {
    expect(PLAN_LIMITS).toBe(ENFORCED)
  })
  test('every legal page is a draft with sections and no em-dashes', () => {
    const page = readFileSync('src/components/site/legal-page.tsx', 'utf8')
    expect(page).toContain('Draft, pending legal review')
    for (const doc of Object.values(LEGAL_DOCS)) {
      expect(doc.sections.length).toBeGreaterThan(3)
      expect(JSON.stringify(doc)).not.toContain('—')
    }
  })
  test('the old unverified integration count is gone from the site', () => {
    for (const f of ['src/app/layout.tsx', 'src/app/page.tsx']) expect(readFileSync(f, 'utf8')).not.toContain('200+')
  })
})
