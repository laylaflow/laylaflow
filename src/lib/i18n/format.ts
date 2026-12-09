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

/** "3 minutes ago" / "in 2 days" in the language's own words, using the platform's relative-time rules. Never throws. */
export function formatRelative(locale: Locale, value: Date | string | number, now: number = Date.now()): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const seconds = Math.round((date.getTime() - now) / 1000)
  const abs = Math.abs(seconds)
  const [unit, size]: [Intl.RelativeTimeFormatUnit, number] =
    abs < 60 ? ['second', 1] : abs < 3600 ? ['minute', 60] : abs < 86400 ? ['hour', 3600] : abs < 2592000 ? ['day', 86400] : abs < 31536000 ? ['month', 2592000] : ['year', 31536000]
  try { return new Intl.RelativeTimeFormat(tag(locale), { numeric: 'auto' }).format(Math.round(seconds / size), unit) } catch { return date.toISOString() }
}
