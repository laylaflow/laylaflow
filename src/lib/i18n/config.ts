/** Supported interface languages and how a request picks one. Pure, no React, safe on server and client. */
export const SUPPORTED_LOCALES = ['en', 'fr', 'es', 'pt', 'ar', 'sw'] as const
export type Locale = (typeof SUPPORTED_LOCALES)[number]
export const DEFAULT_LOCALE: Locale = 'en'
export const LOCALE_COOKIE = 'laylaflow_locale'
export const LOCALE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365

/** Each language written in itself, so a person can find theirs whatever the current language is. */
export const LOCALE_NAMES: Record<Locale, string> = {
  en: 'English',
  fr: 'Français',
  es: 'Español',
  pt: 'Português',
  ar: 'العربية',
  sw: 'Kiswahili',
}

const RTL_LOCALES: ReadonlySet<Locale> = new Set<Locale>(['ar'])

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value)
}

export function directionOf(locale: Locale): 'ltr' | 'rtl' {
  return RTL_LOCALES.has(locale) ? 'rtl' : 'ltr'
}

/** Map a language tag such as "pt-BR" or "fr_CA" to a supported locale, or null. */
export function matchLocale(tag: string): Locale | null {
  const base = tag.trim().toLowerCase().replace('_', '-').split('-')[0]
  return isLocale(base) ? base : null
}

/** Parse an Accept-Language header into supported locales, best first. Malformed parts are ignored. */
export function parseAcceptLanguage(header: string | null | undefined): Locale[] {
  if (!header || header.length > 500) return []
  const ranked: Array<{ locale: Locale; q: number; order: number }> = []
  header.split(',').forEach((part, order) => {
    const [tag, ...params] = part.trim().split(';')
    if (!tag || tag === '*') return
    const locale = matchLocale(tag)
    if (!locale) return
    let q = 1
    for (const param of params) {
      if (!/^\s*q\s*=/i.test(param)) continue
      const m = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(param)
      q = m ? Number(m[1]) : Number.NaN
    }
    if (!Number.isFinite(q) || q <= 0 || q > 1) return
    ranked.push({ locale, q, order })
  })
  ranked.sort((a, b) => b.q - a.q || a.order - b.order)
  return ranked.map(r => r.locale).filter((l, i, all) => all.indexOf(l) === i)
}

/** A saved choice wins, then the browser's language, then English. */
export function resolveLocale(input: { cookie?: string | null; acceptLanguage?: string | null }): Locale {
  if (isLocale(input.cookie)) return input.cookie
  return parseAcceptLanguage(input.acceptLanguage)[0] ?? DEFAULT_LOCALE
}
