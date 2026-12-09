'use client'

import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react'
import { DEFAULT_LOCALE, LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE_SECONDS, directionOf, isLocale, type Locale } from './config'
import { formatDate, formatMoneyMinor, formatNumber, formatRelative } from './format'
import { translate } from './translate'

interface I18nValue {
  locale: Locale
  dir: 'ltr' | 'rtl'
  /** Translate a key; `fallback` is shown when the key has no entry (so untranslated screens keep their English). */
  t: (key: string, vars?: Record<string, string | number>, fallback?: string) => string
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string
  formatMoneyMinor: (minor: number, currency: string) => string
  formatDate: (value: Date | string | number, options?: Intl.DateTimeFormatOptions) => string
  formatRelative: (value: Date | string | number) => string
}

function build(locale: Locale): I18nValue {
  return {
    locale,
    dir: directionOf(locale),
    t: (key, vars, fallback) => translate(locale, key, vars, fallback),
    formatNumber: (v, o) => formatNumber(locale, v, o),
    formatMoneyMinor: (m, c) => formatMoneyMinor(locale, m, c),
    formatDate: (v, o) => formatDate(locale, v, o),
    formatRelative: v => formatRelative(locale, v),
  }
}

const I18nContext = createContext<I18nValue>(build(DEFAULT_LOCALE))

export function I18nProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  const value = useMemo(() => build(locale), [locale])
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nValue {
  return useContext(I18nContext)
}

/** Save the choice in a cookie (read by the server on the next request) and reload so the whole page switches. */
export function useSetLocale(): (next: string) => void {
  return useCallback((next: string) => {
    if (!isLocale(next)) return
    try {
      document.cookie = `${LOCALE_COOKIE}=${next}; Path=/; Max-Age=${LOCALE_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax`
      window.location.reload()
    } catch { /* cookies blocked: stay in the current language */ }
  }, [])
}
