/** Locale-aware numbers, money and dates. Never throws: bad input falls back to a plain rendering. */
import { DEFAULT_LOCALE, type Locale } from './config'

const INTL_TAG: Record<Locale, string> = { en: 'en', fr: 'fr', es: 'es', pt: 'pt', ar: 'ar', sw: 'sw' }
const tag = (locale: Locale) => INTL_TAG[locale] ?? INTL_TAG[DEFAULT_LOCALE]

export function formatNumber(locale: Locale, value: number, options?: Intl.NumberFormatOptions): string {
  if (!Number.isFinite(value)) return String(value)
  try { return new Intl.NumberFormat(tag(locale), options).format(value) } catch { return String(value) }
}

/** Digits after the decimal point for a currency (USD 2, JPY 0, KWD 3), as Intl defines it. */
export function currencyExponent(currency: string): number {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
  } catch { return 2 }
}

/** Format an amount held in minor units (cents, kobo, pence), the way payment providers hand it over. */
export function formatMoneyMinor(locale: Locale, minor: number, currency: string): string {
  const code = currency.trim().toUpperCase()
  if (!Number.isFinite(minor)) return String(minor)
  const major = minor / 10 ** currencyExponent(code)
  try { return new Intl.NumberFormat(tag(locale), { style: 'currency', currency: code }).format(major) } catch { return `${major} ${code}` }
}

export function formatDate(locale: Locale, value: Date | string | number, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  try { return new Intl.DateTimeFormat(tag(locale), options).format(date) } catch { return date.toISOString() }
}
