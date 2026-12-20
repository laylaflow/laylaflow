'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { ShieldAlert } from 'lucide-react'
import { api, ApiClientError } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'

const message = (err: unknown, fallback: string) => (err instanceof ApiClientError ? err.message : fallback)

interface OrgRead { id?: string; require_mfa?: boolean }
interface PersonalMfa { enabled?: boolean }

/**
 * The organization side of two-factor sign-in. Owners and admins can require every member to
 * keep two-factor on (the API refuses to enable it while they have none of their own, and a
 * member with no factor is blocked from the organization's API until they enroll). Everyone
 * else sees a notice while the requirement is unmet.
 */
export function OrgMfaCard() {
  const user = useAppStore((s) => s.user)
  const [requireMfa, setRequireMfa] = useState<boolean | null>(null)
  const [personalEnabled, setPersonalEnabled] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)

  const isPrivileged = user?.role === 'owner' || user?.role === 'admin'

  const load = useCallback(async () => {
    if (!user?.orgId) return
    try {
      const res = await api.get<OrgRead>(`/api/v1/organizations/${user.orgId}`)
      if (res.success) setRequireMfa(Boolean((res.data as OrgRead)?.require_mfa))
    } catch { /* the card simply stays quiet if the organization cannot be read */ }
    try {
      const res = await api.get<PersonalMfa>('/api/v1/profile/mfa')
      if (res.success) setPersonalEnabled(Boolean((res.data as PersonalMfa)?.enabled))
    } catch { setPersonalEnabled(null) }
  }, [user?.orgId])
  useEffect(() => { void load() }, [load])

  async function toggle(next: boolean) {
    if (!user?.orgId) return
    setBusy(true)
    try {
      const res = await api.put<OrgRead>(`/api/v1/organizations/${user.orgId}`, { require_mfa: next })
      if (res.success) {
        setRequireMfa(Boolean(res.data?.require_mfa))
        toast.success(next ? 'Two-factor sign-in is required for everyone' : 'Two-factor sign-in is no longer required')
      }
    } catch (err) {
      toast.error(message(err, 'Could not update the organization setting'))
    } finally {
      setBusy(false)
    }
  }

  if (requireMfa === null) return null

  const unmet = requireMfa && personalEnabled === false

  if (!isPrivileged) {
    if (!unmet) return null
    return (
      <Card data-testid="org-mfa-card">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg"><ShieldAlert className="size-5" />Two-factor is required by your organization</CardTitle>
          <CardDescription>Set up two-factor sign-in below to keep using your organization&apos;s workspace.</CardDescription>
        </CardHeader>
      </Card>
    )
  }

  return (
    <Card data-testid="org-mfa-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg"><ShieldAlert className="size-5" />Require two-factor for everyone</CardTitle>
        <CardDescription>
          Members who have not set up two-factor sign-in are asked to enroll before they can use the
          workspace. You need two-factor on your own account before turning this on.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-slate-600" data-testid="org-mfa-state">
            {requireMfa ? 'Two-factor sign-in is required for every member.' : 'Two-factor sign-in is optional for members.'}
          </p>
          <Switch
            checked={requireMfa}
            disabled={busy}
            onCheckedChange={(next) => { void toggle(next) }}
            data-testid="org-mfa-toggle"
            aria-label="Require two-factor for everyone"
          />
        </div>
        {requireMfa && personalEnabled === false ? (
          <p className="mt-3 text-sm text-amber-700">Your organization requires two-factor — set it up in the card below.</p>
        ) : null}
      </CardContent>
    </Card>
  )
}
