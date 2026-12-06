// i18n: language choice, catalogs stay complete, translation fallbacks, locale formats, and the wiring.
import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import {
  DEFAULT_LOCALE, LOCALE_NAMES, SUPPORTED_LOCALES, directionOf, isLocale, matchLocale, parseAcceptLanguage, resolveLocale,
} from '@/lib/i18n/config'
import { CATALOGS, isMessageKey, translate } from '@/lib/i18n/translate'
import { en } from '@/lib/i18n/messages/en'
import { currencyExponent, formatDate, formatMoneyMinor, formatNumber } from '@/lib/i18n/format'

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()

describe('language choice', () => {
  it('matches regional tags to a supported language', () => {
    expect(matchLocale('pt-BR')).toBe('pt')
    expect(matchLocale('fr_CA')).toBe('fr')
    expect(matchLocale('AR')).toBe('ar')
    expect(matchLocale('de')).toBeNull()
    expect(matchLocale('')).toBeNull()
  })
  it('orders Accept-Language by quality, then position, ignoring unknown and malformed parts', () => {
    expect(parseAcceptLanguage('de,fr;q=0.8,es;q=0.9,en;q=0.1')).toEqual(['es', 'fr', 'en'])
    expect(parseAcceptLanguage('pt-BR,pt;q=0.9,en;q=0.8')).toEqual(['pt', 'en'])
    expect(parseAcceptLanguage('fr;q=abc,es;q=0,sw;q=2,*')).toEqual([])
    expect(parseAcceptLanguage(null)).toEqual([])
    expect(parseAcceptLanguage('x'.repeat(600))).toEqual([])
  })
  it('a saved choice wins, then the browser, then English', () => {
    expect(resolveLocale({ cookie: 'ar', acceptLanguage: 'fr' })).toBe('ar')
    expect(resolveLocale({ cookie: 'xx', acceptLanguage: 'fr-FR,fr;q=0.9' })).toBe('fr')
    expect(resolveLocale({ cookie: undefined, acceptLanguage: 'de' })).toBe(DEFAULT_LOCALE)
    expect(resolveLocale({})).toBe('en')
  })
  it('only Arabic is right to left', () => {
    for (const l of SUPPORTED_LOCALES) expect(directionOf(l)).toBe(l === 'ar' ? 'rtl' : 'ltr')
    expect(isLocale('en')).toBe(true)
    expect(isLocale('EN')).toBe(false)
    expect(isLocale(undefined)).toBe(false)
  })
  it('every language has a name written in itself', () => {
    for (const l of SUPPORTED_LOCALES) expect(LOCALE_NAMES[l].length).toBeGreaterThan(1)
  })
})

describe('catalogs', () => {
  const keys = Object.keys(en)
  for (const locale of SUPPORTED_LOCALES) {
    it(`${locale} has exactly the English keys, no empty text, and the same placeholders`, () => {
      const catalog = CATALOGS[locale] as Record<string, string>
      expect(Object.keys(catalog).sort()).toEqual([...keys].sort())
      for (const key of keys) {
        expect(catalog[key].trim().length).toBeGreaterThan(0)
        expect(placeholders(catalog[key])).toEqual(placeholders((en as Record<string, string>)[key]))
      }
    })
  }
  it('non-English catalogs actually differ from English for navigation labels', () => {
    for (const locale of SUPPORTED_LOCALES.filter(l => l !== 'en')) {
      const same = keys.filter(k => k.startsWith('nav.') && (CATALOGS[locale] as Record<string, string>)[k] === (en as Record<string, string>)[k])
      // A few product names are legitimately the same (Variables, Canvas-like loanwords); most must be translated.
      expect(same.length).toBeLessThan(8)
    }
  })
})

describe('translate', () => {
  it('translates, interpolates and keeps unknown placeholders visible', () => {
    expect(translate('fr', 'nav.dashboard')).toBe('Tableau de bord')
    expect(translate('es', 'billing.upgradeTo', { plan: 'Pro' })).toBe('Mejorar a Pro')
    expect(translate('en', 'billing.upgradeTo')).toBe('Upgrade to {plan}')
    expect(translate('en', 'billing.renewsOn', { other: 1 })).toBe('Renews on {date}')
  })
  it('falls back to the supplied English, then to the key, never to blank', () => {
    expect(translate('fr', 'nav.not-a-page', undefined, 'Some Page')).toBe('Some Page')
    expect(translate('fr', 'nav.not-a-page')).toBe('nav.not-a-page')
    expect(isMessageKey('nav.dashboard')).toBe(true)
    expect(isMessageKey('toString')).toBe(false)
    expect(translate('fr', 'toString')).toBe('toString')
  })
  it('does not interpret values as markup or as further placeholders', () => {
    expect(translate('en', 'billing.upgradeTo', { plan: '{date}' })).toBe('Upgrade to {date}')
  })
})

describe('formats', () => {
  it('formats minor-unit money using each currency\'s own decimals', () => {
    expect(currencyExponent('USD')).toBe(2)
    expect(currencyExponent('JPY')).toBe(0)
    expect(currencyExponent('KWD')).toBe(3)
    expect(currencyExponent('nope')).toBe(2)
    expect(formatMoneyMinor('en', 2000, 'USD')).toBe('$20.00')
    expect(formatMoneyMinor('en', 3000, 'jpy')).toContain('3,000')
    expect(formatMoneyMinor('fr', 1900, 'EUR')).toMatch(/19,00\s€/)
    expect(formatMoneyMinor('en', 1500, 'NGN')).toContain('15.00')
  })
  it('uses the locale\'s digits and separators and survives bad input', () => {
    expect(formatNumber('en', 1234567.5)).toBe('1,234,567.5')
    expect(formatNumber('de' as never, 1234.5)).toBeTruthy()
    expect(formatNumber('ar', 12)).not.toBe('')
    expect(formatNumber('en', Number.NaN)).toBe('NaN')
    expect(formatMoneyMinor('en', Number.NaN, 'USD')).toBe('NaN')
    expect(formatMoneyMinor('en', 100, 'bad!')).toContain('BAD!')
    expect(formatDate('en', 'garbage')).toBe('')
    expect(formatDate('en', '2026-12-05T12:00:00Z', { dateStyle: 'medium', timeZone: 'UTC' })).toBe('Dec 5, 2026')
    expect(formatDate('fr', '2026-12-05T12:00:00Z', { dateStyle: 'long', timeZone: 'UTC' })).toBe('5 décembre 2026')
  })
})

describe('wiring', () => {
  const read = (f: string) => fs.readFileSync(f, 'utf8')
  it('the root layout sets lang and dir from the resolved language', () => {
    const layout = read('src/app/layout.tsx')
    expect(layout).toContain('lang={locale} dir={directionOf(locale)}')
    expect(layout).toContain('<I18nProvider locale={locale}>')
    expect(layout).toContain('export default async function RootLayout')
  })
  it('the sidebar translates labels with an English fallback, the header carries the switcher', () => {
    const sidebar = read('src/components/layout/sidebar.tsx')
    expect(sidebar).toContain("t(`nav.${item.page}`, undefined, item.label)")
    expect(sidebar).toContain("t(`nav.section.${section.id}`, undefined, section.label)")
    expect(read('src/components/layout/header.tsx')).toContain('<LocaleSwitcher />')
  })
  it('every sidebar page and section has a navigation message', () => {
    const sidebar = read('src/components/layout/sidebar.tsx')
    for (const m of sidebar.matchAll(/\{ page: '([a-z-]+)', label:/g)) {
      if (m[1] === 'operator-app-requests') continue // shown only to the platform operator, deliberately English
      expect(`nav.${m[1]}` in en).toBe(true)
    }
    for (const m of sidebar.matchAll(/\{ id: '([a-z-]+)', label:/g)) expect(`nav.section.${m[1]}` in en).toBe(true)
  })
})
