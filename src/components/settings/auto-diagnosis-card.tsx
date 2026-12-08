'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Stethoscope } from 'lucide-react'
import { api } from '@/lib/api-client'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'

/** Opt-in: diagnose failed runs automatically. A person still reviews every proposed repair. */
export function AutoDiagnosisCard({ orgId, canManage }: { orgId: string; canManage: boolean }) {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const path = `/api/v1/organizations/${orgId}/auto-diagnosis`

  const load = useCallback(async () => {
    const response = await api.get<{ enabled: boolean }>(path)
    if (response.success && response.data) setEnabled(response.data.enabled)
  }, [path])
  useEffect(() => { void load().catch(() => {}) }, [load])

  async function change(next: boolean) {
    setBusy(true)
    try {
      const response = await api.put<{ enabled: boolean }>(path, { enabled: next })
      if (!response.success) throw new Error(response.error)
      setEnabled(next)
      toast.success(next ? 'Failed runs will be diagnosed automatically.' : 'Automatic diagnosis is off.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save the setting')
    } finally { setBusy(false) }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2"><Stethoscope className="h-5 w-5" aria-hidden /> Automatic diagnosis</CardTitle>
        <CardDescription>
          When a run fails, an AI reviews its redacted record and saves a diagnosis, with a proposed fix when a safe one exists. Nothing is changed until an owner or admin approves it.
          This sends redacted run data to the AI provider and uses your AI token budget, at most 10 diagnoses a day.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center gap-3">
          <Switch id="auto-diagnosis" checked={enabled === true} disabled={!canManage || busy || enabled === null} onCheckedChange={change} />
          <Label htmlFor="auto-diagnosis">{enabled ? 'On' : 'Off'}{!canManage ? ' (only owners and admins can change this)' : ''}</Label>
        </div>
      </CardContent>
    </Card>
  )
}
