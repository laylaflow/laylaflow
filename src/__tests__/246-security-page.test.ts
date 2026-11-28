import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import sitemap from '@/app/sitemap'

const read = (p: string) => readFileSync(p, 'utf8')

describe('security page', () => {
  test('is in the sitemap and linked from the footer', () => {
    expect(sitemap().some(e => e.url.endsWith('/security'))).toBe(true)
    expect(read('src/components/site/site-chrome.tsx')).toContain('href="/security"')
  })
  test('has no draft banner and states what is not claimed', () => {
    const page = read('src/app/security/page.tsx')
    expect(page).not.toMatch(/draft|pending review/i)
    expect(page).toContain('security-not-yet')
    expect(page).toContain('SITE.contactEmail')
    expect(page).not.toMatch(/—|–/)
  })
  // Each claim on the page is tied to the code that makes it true. If one of these fails, change the page or the code.
  test('claims on the page match the code', () => {
    expect(read('src/services/credential-vault.ts')).toContain("'aes-256-gcm'")
    expect(read('src/services/credential-vault.ts')).toContain('CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS')
    expect(read('src/lib/mfa.ts')).toContain('aal2')
    expect(read('src/services/audit-log-chaining.ts')).toContain('SHA-256')
    expect(read('src/lib/api-handler.ts')).toContain('requireOrgRole')
    expect(read('src/services/event-delivery-worker.ts')).toContain('signLaylaFlowEventDelivery')
    expect(read('src/services/node-executors/http.ts')).toMatch(/metadata/i)
    expect(read('src/services/connectors/http-client.ts')).toMatch(/redirect/i)
    expect(read('src/proxy.ts')).toContain('Content-Security-Policy')
    expect(read('next.config.ts')).toContain('Strict-Transport-Security')
    expect(read('src/services/rate-limiter.ts')).toContain('REDIS_URL')
    expect(read('src/lib/legal-content.ts')).toContain('90 days by default')
  })
  test('does not claim certifications or sign-on features the code lacks', () => {
    const page = read('src/app/security/page.tsx')
    expect(page).toContain('have not completed a SOC 2')
    expect(page).toContain('SAML')
  })
})
