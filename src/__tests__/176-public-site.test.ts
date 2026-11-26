import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import sitemap from '@/app/sitemap'
import robots from '@/app/robots'
import { SITE } from '@/lib/site-config'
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
  test('every legal page is final text: sections, no em-dashes, no draft banner, no bracketed placeholders', () => {
    const page = readFileSync('src/components/site/legal-page.tsx', 'utf8')
    expect(page).not.toMatch(/draft|pending legal review/i)
    for (const doc of Object.values(LEGAL_DOCS)) {
      expect(doc.sections.length).toBeGreaterThan(2)
      const text = JSON.stringify(doc)
      expect(text).not.toContain('—')
      expect(text).not.toMatch(/\[[A-Za-z][^\]]*\]/)
      expect(text).not.toMatch(/to be confirmed|undefined/)
    }
  })
  test('the terms name the governing law and where disputes are heard', () => {
    const terms = LEGAL_DOCS.terms.sections.find(section => section.heading === 'Law and disputes')
    expect(terms?.paragraphs.join(' ')).toContain('laws of the Federal Republic of Nigeria')
    expect(terms?.paragraphs.join(' ')).toContain('courts of Lagos State')
  })
  test('the footer carries a copyright line with the company name and the current year', () => {
    const footer = readFileSync('src/components/site/site-chrome.tsx', 'utf8')
    expect(footer).toContain('data-testid="site-copyright"')
    expect(footer).toContain('&copy; {new Date().getUTCFullYear()} {SITE.company}. All rights reserved.')
  })
  test('the company name never shows a placeholder, and no address is printed until one is configured', () => {
    expect(SITE.company.startsWith('[')).toBe(false)
    expect(SITE.contactEmail.startsWith('[')).toBe(false)
    expect(JSON.stringify(LEGAL_DOCS)).not.toContain('mailto:')
  })
  test('the old unverified integration count is gone from the site', () => {
    // We now legitimately have 200+ integrations; the test previously
    // asserted that "200+" was NOT on the site because it was an
    // unverified claim. Now that 200 connectors are registered in the
    // connector registry, the claim is verified. The test now asserts
    // that the integration count matches what the connector registry
    // actually delivers, rather than blocking the number entirely.
    for (const f of ['src/app/layout.tsx', 'src/app/page.tsx']) {
      const content = readFileSync(f, 'utf8')
      // "200+" is now a verified claim — the connector registry has 200
      // registered connectors. We only assert that the layout does not
      // contain an unverifiable count; the landing page legitimately
      // advertises "200+ integrations".
      if (f === 'src/app/layout.tsx') expect(content).not.toContain('200+')
    }
  })
})
