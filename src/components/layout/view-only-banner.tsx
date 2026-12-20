'use client'

import { Eye } from 'lucide-react'
import { useAppStore } from '@/lib/store'
import { useI18n } from '@/lib/i18n/provider'

/** Shown to view-only members, so they know why saving is refused before they try. */
export function ViewOnlyBanner() {
  const { t } = useI18n()
  const role = useAppStore(s => s.user?.role)
  if (role !== 'viewer') return null
  return (
    <div role="status" data-testid="view-only-banner" className="flex items-center gap-2 border-b border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-900">
      <Eye className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{t('viewOnly.banner')}</span>
    </div>
  )
}
