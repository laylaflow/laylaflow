'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Users } from 'lucide-react'
import { api } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

interface ScimStatus { configured: boolean; tokenPrefix: string | null; lastUsedAt: string | null; baseUrl: string }
interface ScimCreated { token: string; baseUrl: string }

/** Lets an identity provider (Okta, Entra ID...) create and deactivate members. SCIM never changes owners or admins. */
export function ScimCard({ orgId, canManage }: { orgId: string; canManage: boolean }) {
  const [status, setStatus] = useState<ScimStatus | null>(null)
  const [fresh, setFresh] = useState<ScimCreated | null>(null)
  const [busy, setBusy] = useState(false)
  const path = `/api/v1/organizations/${orgId}/scim`

  const load = useCallback(async () => {
    const response = await api.get<ScimStatus>(path)
    if (response.success && response.data) setStatus(response.data)
  }, [path])
  useEffect(() => { if (canManage) void load().catch(() => {}) }, [load, canManage])
  if (!canManage) return null

  async function create() {
    if (status?.configured && !window.confirm('Create a new token? The current one stops working immediately, and your identity provider must be updated.')) return
    setBusy(true)
    try {
      const response = await api.post<ScimCreated>(path, {})
      if (!response.success) throw new Error(response.error)
      if (!response.data) throw new Error('The server did not return a token')
      setFresh(response.data)
      await load()
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not create the token') } finally { setBusy(false) }
  }

  async function revoke() {
    if (!window.confirm('Revoke the SCIM token? Your identity provider will stop provisioning immediately.')) return
    setBusy(true)
    try {
      const response = await api.delete<{ configured: boolean }>(path)
      if (!response.success) throw new Error(response.error)
      setFresh(null)
      await load()
      toast.success('SCIM token revoked.')
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not revoke the token') } finally { setBusy(false) }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2"><Users className="h-5 w-5" aria-hidden /> User provisioning (SCIM)</CardTitle>
        <CardDescription>
          Let your identity provider add people as members and deactivate them when they leave. It can never change owners or admins, and removed people lose access at once.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {status && (
          <div className="text-sm text-slate-600 space-y-1">
            <p>Base URL: <code className="select-all">{status.baseUrl}</code></p>
            <p>{status.configured ? `Token ${status.tokenPrefix}… ${status.lastUsedAt ? `last used ${new Date(status.lastUsedAt).toLocaleString()}` : 'not used yet'}` : 'No token yet.'}</p>
          </div>
        )}
        {fresh && (
          <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
            <p className="font-medium text-amber-900">Copy this token now. It cannot be shown again.</p>
            <code className="mt-1 block break-all select-all text-xs">{fresh.token}</code>
          </div>
        )}
        <div className="flex gap-2">
          <Button size="sm" disabled={busy} onClick={create}>{status?.configured ? 'Replace token' : 'Create token'}</Button>
          {status?.configured && <Button size="sm" variant="outline" disabled={busy} onClick={revoke}>Revoke</Button>}
        </div>
      </CardContent>
    </Card>
  )
}
