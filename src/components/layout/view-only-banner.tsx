'use client'

import { Eye } from 'lucide-react'
import { useAppStore } from '@/lib/store'

/** Shown to view-only members, so they know why saving is refused before they try. */
export function ViewOnlyBanner() {
  const role = useAppStore(s => s.user?.role)
  if (role !== 'viewer') return null
  return (
    <div role="status" data-testid="view-only-banner" className="flex items-center gap-2 border-b border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-900">
      <Eye className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>You have view-only access. You can look around, but changes will not be saved. Ask an owner or admin if you need to edit.</span>
    </div>
  )
}
