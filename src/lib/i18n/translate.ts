import { DEFAULT_LOCALE, type Locale } from './config'
import { ar } from './messages/ar'
import { en, type MessageKey, type Messages } from './messages/en'
import { es } from './messages/es'
import { fr } from './messages/fr'
import { pt } from './messages/pt'
import { sw } from './messages/sw'

export type { MessageKey } from './messages/en'

export const CATALOGS: Record<Locale, Messages> = { en, fr, es, pt, ar, sw }

export function isMessageKey(key: string): key is MessageKey {
  return Object.prototype.hasOwnProperty.call(en, key)
}

/**
 * Translate a key. Falls back to English, then to `fallback`, then to the key itself, so a missing string
 * never renders blank. `{name}` placeholders are replaced from `vars`; unknown placeholders are left as is.
 */
export function translate(locale: Locale, key: string, vars?: Record<string, string | number>, fallback?: string): string {
  let text: string | undefined
  if (isMessageKey(key)) text = CATALOGS[locale]?.[key] || CATALOGS[DEFAULT_LOCALE][key]
  const base = text ?? fallback ?? key
  if (!vars) return base
  return base.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole))
}
