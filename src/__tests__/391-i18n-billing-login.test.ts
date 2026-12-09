// i18n coverage for the billing and sign-in screens: every key they use exists in all six languages,
// and the screens no longer hard-code English or the en-US number/date format.
import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import { SUPPORTED_LOCALES } from '@/lib/i18n/config'
import { CATALOGS, translate } from '@/lib/i18n/translate'
import { en } from '@/lib/i18n/messages/en'
import { formatRelative } from '@/lib/i18n/format'

const read = (p: string) => fs.readFileSync(p, 'utf8')
const usedKeys = (src: string, prefix: string) =>
  [...new Set([...src.matchAll(new RegExp(`t\\('(${prefix}\\.[A-Za-z.]+)'`, 'g'))].map(m => m[1]))]

describe('billing and sign-in translations', () => {
  const billing = read('src/components/settings/billing-page.tsx')
  const login = read('src/components/auth/login-page.tsx')
  const dash = read('src/components/dashboard/dashboard-page.tsx')
  const hist = read('src/components/executions/execution-history-page.tsx')
  const keys = [...usedKeys(billing, 'billing'), ...usedKeys(login, 'auth'), ...usedKeys(dash, 'dashboard'), ...usedKeys(hist, 'executions')]

  it('uses a meaningful number of keys and every one exists in English', () => {
    expect(keys.length).toBeGreaterThanOrEqual(60)
    for (const k of keys) expect(Object.prototype.hasOwnProperty.call(en, k)).toBe(true)
  })
  it('every key is translated (not left as English) in every non-English language', () => {
    const sameAsEnglishOk = new Set(['auth.email', 'auth.show', 'dashboard.conversations', 'dashboard.col.version', 'dashboard.col.status', 'executions.col.status', 'executions.view', 'executions.col.actions'])
    for (const loc of SUPPORTED_LOCALES) {
      if (loc === 'en') continue
      for (const k of keys) {
        const v = (CATALOGS[loc] as Record<string, string>)[k]
        expect(v && v.length > 0).toBe(true)
        if (!sameAsEnglishOk.has(k)) expect(v).not.toBe((en as Record<string, string>)[k])
      }
    }
  })
  it('placeholders interpolate in every language', () => {
    for (const loc of SUPPORTED_LOCALES) {
      expect(translate(loc, 'billing.graceEnded', { plan: 'pro' })).toContain('pro')
      expect(translate(loc, 'billing.graceDaysLeft', { count: 4 })).toContain('4')
    }
  })
  it('the billing page formats numbers and dates by language, not en-US', () => {
    expect(billing).not.toContain("toLocaleString('en-US')")
    expect(billing).not.toContain('toLocaleDateString()')
    expect(billing).toContain('formatDate(')
    expect(billing).toContain('formatNumber(')
  })
})

describe('dashboard translations', () => {
  const dash = read('src/components/dashboard/dashboard-page.tsx')
  it('run statuses are translated in every language and used by the dashboard', () => {
    for (const st of ['completed', 'running', 'failed', 'timeout', 'pending', 'waiting', 'cancelled']) {
      for (const loc of SUPPORTED_LOCALES) expect((CATALOGS[loc] as Record<string, string>)[`execution.status.${st}`]?.length).toBeGreaterThan(0)
    }
    expect(dash).toContain('execution.status.${exec.status}')
  })
  it('no longer hard-codes its main English headings', () => {
    for (const lit of ['>Workspace overview<', 'Recent Workflows\n', 'Quick Actions\n', "'Create a workflow'"]) expect(dash).not.toContain(lit)
  })
  it('the onboarding progress interpolates both numbers in every language', () => {
    for (const loc of SUPPORTED_LOCALES) {
      const text = translate(loc, 'dashboard.onboarding.progress', { done: 2, total: 4 })
      expect(text).toContain('2'); expect(text).toContain('4')
    }
  })
})

describe('relative times and execution history', () => {
  const now = Date.parse('2026-12-09T12:00:00Z')
  it('writes relative times in the chosen language, not English date-fns', () => {
    expect(formatRelative('en', now - 3 * 60000, now)).toBe('3 minutes ago')
    expect(formatRelative('fr', now - 3 * 60000, now)).toContain('3')
    expect(formatRelative('fr', now - 3 * 60000, now)).not.toBe(formatRelative('en', now - 3 * 60000, now))
    expect(formatRelative('es', now - 2 * 86400000, now)).not.toContain('ago')
    expect(formatRelative('en', 'garbage', now)).toBe('')
    for (const loc of SUPPORTED_LOCALES) expect(formatRelative(loc, now + 2 * 3600000, now).length).toBeGreaterThan(0)
  })
  it('the history and dashboard pages no longer use English-only date-fns wording', () => {
    for (const f of ['src/components/executions/execution-history-page.tsx', 'src/components/dashboard/dashboard-page.tsx']) {
      expect(read(f)).not.toContain('formatDistanceToNow')
    }
  })
  it('counts use singular and plural keys', () => {
    expect(translate('en', 'executions.countOne', { count: 1 })).toBe('1 execution')
    expect(translate('en', 'executions.countOther', { count: 5 })).toBe('5 executions')
  })
})
