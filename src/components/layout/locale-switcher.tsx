'use client'

import { Languages } from 'lucide-react'
import { LOCALE_NAMES, SUPPORTED_LOCALES } from '@/lib/i18n/config'
import { useI18n, useSetLocale } from '@/lib/i18n/provider'

/** Language picker. Each language is named in itself so it can be found from any current language. */
export function LocaleSwitcher() {
  const { locale, t } = useI18n()
  const setLocale = useSetLocale()
  return (
    <label className="flex items-center gap-1.5 text-sm text-slate-600">
      <Languages className="h-4 w-4" aria-hidden="true" />
      <span className="sr-only">{t('common.language')}</span>
      <select
        data-testid="locale-switcher"
        aria-label={t('common.language')}
        value={locale}
        onChange={e => setLocale(e.target.value)}
        className="bg-transparent border border-slate-200 rounded-md px-1.5 py-1 text-sm"
      >
        {SUPPORTED_LOCALES.map(code => (
          <option key={code} value={code} lang={code}>{LOCALE_NAMES[code]}</option>
        ))}
      </select>
    </label>
  )
}
