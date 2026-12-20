'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Building2, Loader2, Trash2 } from 'lucide-react'
import { api, ApiClientError } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

const message = (err: unknown, fallback: string) => (err instanceof ApiClientError ? err.message : fallback)

interface OrgRead { id?: string; require_sso?: boolean }
interface Connection { id: string; domains?: string[]; displayName?: string | null; idpEntityId?: string; status?: string; createdAt?: string }

/**
 * The organization side of enterprise single sign-on. Owners and admins register their
 * identity provider (metadata URL or XML plus the email domains it owns), see what is
 * connected, and can require every member to sign in through it. Everyone else sees a
 * notice while the requirement is on: sign-in happens through the company's provider,
 * using the enterprise sign-in on the login page.
 */
export function OrgSsoCard() {
  const user = useAppStore((s) => s.user)
  const [requireSso, setRequireSso] = useState<boolean | null>(null)
  const [connections, setConnections] = useState<Connection[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [metadataUrl, setMetadataUrl] = useState('')
  const [domains, setDomains] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [registering, setRegistering] = useState(false)

  const isPrivileged = user?.role === 'owner' || user?.role === 'admin'

  const load = useCallback(async () => {
    if (!user?.orgId) return
    try {
      const res = await api.get<OrgRead>(`/api/v1/organizations/${user.orgId}`)
      if (res.success) setRequireSso(Boolean((res.data as OrgRead)?.require_sso))
    } catch { /* the card simply stays quiet if the organization cannot be read */ }
    try {
      const res = await api.get<{ connections: Connection[] }>(`/api/v1/organizations/${user.orgId}/sso/connections`)
      if (res.success) setConnections(res.data?.connections ?? [])
    } catch { setConnections(null) }
  }, [user?.orgId])
  useEffect(() => { void load() }, [load])

  async function toggle(next: boolean) {
    if (!user?.orgId) return
    setBusy(true)
    try {
      const res = await api.put<OrgRead>(`/api/v1/organizations/${user.orgId}`, { require_sso: next })
      if (res.success) {
        setRequireSso(Boolean(res.data?.require_sso))
        toast.success(next ? 'Single sign-on is required for everyone' : 'Single sign-on is no longer required')
      }
    } catch (err) {
      toast.error(message(err, 'Could not update the organization setting'))
    } finally {
      setBusy(false)
    }
  }

  async function register() {
    if (!user?.orgId || !metadataUrl.trim() || !domains.trim()) return
    setRegistering(true)
    try {
      const res = await api.post<Connection>(`/api/v1/organizations/${user.orgId}/sso/connections`, {
        metadataUrl: metadataUrl.trim(),
        domains: domains.split(',').map((d) => d.trim()).filter(Boolean),
        ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
      })
      if (res.success) {
        toast.success('Identity provider connected')
        setMetadataUrl(''); setDomains(''); setDisplayName('')
        await load()
      }
    } catch (err) {
      toast.error(message(err, 'Could not register the identity provider'))
    } finally {
      setRegistering(false)
    }
  }

  async function remove(connectionId: string) {
    if (!user?.orgId) return
    setBusy(true)
    try {
      const res = await api.delete(`/api/v1/organizations/${user.orgId}/sso/connections?connectionId=${encodeURIComponent(connectionId)}`)
      if (res.success) {
        toast.success('Connection removed')
        await load()
      }
    } catch (err) {
      toast.error(message(err, 'Could not remove the connection'))
    } finally {
      setBusy(false)
    }
  }

  if (requireSso === null) return null

  if (!isPrivileged) {
    if (!requireSso) return null
    return (
      <Card data-testid="org-sso-card">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg"><Building2 className="size-5" />Your organization signs in with single sign-on</CardTitle>
          <CardDescription>Use the enterprise sign-in on the login page with your work email. Password sign-in no longer reaches this workspace.</CardDescription>
        </CardHeader>
      </Card>
    )
  }

  return (
    <Card data-testid="org-sso-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg"><Building2 className="size-5" />Enterprise single sign-on (SAML)</CardTitle>
        <CardDescription>
          Connect your identity provider — Okta, Entra ID, OneLogin or any SAML 2.0 provider — with its metadata
          URL and the email domains it owns. When requiring is on, members sign in through the provider and
          password sign-in no longer reaches the workspace.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-slate-600" data-testid="org-sso-state">
            {requireSso ? 'Single sign-on is required for every member.' : 'Single sign-on is optional for members.'}
          </p>
          <Switch
            checked={requireSso}
            disabled={busy || (connections?.length ?? 0) === 0}
            onCheckedChange={(next) => { void toggle(next) }}
            data-testid="org-sso-toggle"
            aria-label="Require single sign-on for everyone"
          />
        </div>

        {connections && connections.length > 0 ? (
          <ul className="space-y-2" data-testid="org-sso-connections">
            {connections.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium text-slate-800">{c.displayName || 'Identity provider'}</p>
                  <p className="truncate text-xs text-slate-500">{(c.domains ?? []).join(', ')}</p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => { void remove(c.id) }}
                  aria-label="Remove connection"
                >
                  <Trash2 className="size-4 text-slate-500" />
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-500">No identity provider connected yet.</p>
        )}

        <div className="space-y-2 border-t border-slate-100 pt-3" data-testid="org-sso-register">
          <Input
            type="url"
            placeholder="Identity provider metadata URL (https://...)"
            value={metadataUrl}
            onChange={(e) => setMetadataUrl(e.target.value)}
            className="h-9 text-xs"
            disabled={registering}
          />
          <div className="flex gap-2">
            <Input
              type="text"
              placeholder="Email domains, comma separated (company.com)"
              value={domains}
              onChange={(e) => setDomains(e.target.value)}
              className="h-9 text-xs"
              disabled={registering}
            />
            <Button
              type="button"
              onClick={() => { void register() }}
              disabled={registering || !metadataUrl.trim() || !domains.trim()}
              className="h-9 shrink-0 text-xs"
              variant="outline"
            >
              {registering ? <Loader2 className="size-3.5 animate-spin" /> : null}
              Connect
            </Button>
          </div>
          <Input
            type="text"
            placeholder="A name for the provider (optional)"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="h-9 text-xs"
            disabled={registering}
          />
        </div>
      </CardContent>
    </Card>
  )
}
