'use client'

import { useEffect, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { api } from '@/lib/api-client'
import { toast } from 'sonner'
import { Loader2, AlertTriangle } from 'lucide-react'

interface FailureSettingsDialogProps {
  open: boolean
  onClose: () => void
  workflowId: string | null
  workflowName: string
}

interface WorkflowListItem {
  id: string
  name: string
  isActive: boolean
  isValid: boolean
  projectId: string
}

interface FailureSettings {
  onFailure?: { errorWorkflowId?: string | null; notifySlack?: boolean }
}

/**
 * Per-workflow failure handling: pick the workflow that runs when this one
 * fails, and control the org-level Slack alert. Saved through the standard
 * workflow update endpoint (owner/admin only, enforced server-side).
 */
export function FailureSettingsDialog({ open, onClose, workflowId, workflowName }: FailureSettingsDialogProps) {
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [errorWorkflowId, setErrorWorkflowId] = useState<string>('none')
  const [notifySlack, setNotifySlack] = useState(true)
  const [candidates, setCandidates] = useState<WorkflowListItem[]>([])

  useEffect(() => {
    if (!open || !workflowId) return
    let cancelled = false
    const load = async () => {
      setLoading(true)
      setError('')
      try {
        const [workflowRes, listRes] = await Promise.all([
          api.get<{ settings?: FailureSettings }>(`/api/v1/workflows/${encodeURIComponent(workflowId)}`),
          api.get<{ workflows?: WorkflowListItem[] }>('/api/v1/workflows?limit=100&sortBy=name&sort=asc'),
        ])
        if (cancelled) return
        if (!workflowRes.success) throw new Error(workflowRes.error || 'Unable to load this workflow')
        const onFailure = workflowRes.data?.settings?.onFailure
        setErrorWorkflowId(onFailure?.errorWorkflowId || 'none')
        setNotifySlack(onFailure?.notifySlack !== false)
        if (!listRes.success) throw new Error(listRes.error || 'Unable to load the workflow list')
        // The list endpoint returns a paginated envelope; accept both shapes defensively.
        const rawList: unknown = listRes.data?.workflows
        const items = (Array.isArray(rawList) ? rawList : []) as Array<Record<string, unknown>>
        setCandidates(items
          .filter((item) => typeof item.id === 'string')
          .map((item) => ({
            id: String(item.id),
            name: String(item.name ?? item.id),
            isActive: item.isActive === true || item.is_active === true,
            isValid: item.isValid === true || item.is_valid === true,
            projectId: String(item.projectId ?? item.project_id ?? ''),
          }))
          .filter((item) => item.id !== workflowId)
          .sort((a, b) => a.name.localeCompare(b.name)))
      } catch (loadError) {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : 'Unable to load the failure settings')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [open, workflowId])

  const save = async () => {
    if (!workflowId) return
    setSaving(true)
    setError('')
    try {
      const settings: FailureSettings = {
        onFailure: {
          errorWorkflowId: errorWorkflowId === 'none' ? null : errorWorkflowId,
          notifySlack,
        },
      }
      const response = await api.put(`/api/v1/workflows/${encodeURIComponent(workflowId)}`, { settings })
      if (!response.success) throw new Error(response.error || 'Unable to save the failure settings')
      toast.success('Failure settings saved')
      onClose()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to save the failure settings')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Failure handling</DialogTitle>
          <DialogDescription>
            What happens automatically when <span className="font-medium text-slate-700">{workflowName}</span> fails or times out.
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading settings…
          </div>
        ) : (
          <div className="space-y-5">
            {error && (
              <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="error-workflow">Run an error workflow</Label>
              <Select value={errorWorkflowId} onValueChange={setErrorWorkflowId}>
                <SelectTrigger id="error-workflow" className="w-full">
                  <SelectValue placeholder="None" />
                </SelectTrigger>
                <SelectContent className="max-h-64">
                  <SelectItem value="none">None — no automatic fallback</SelectItem>
                  {candidates.map((candidate) => (
                    <SelectItem key={candidate.id} value={candidate.id}>
                      {candidate.name}
                      {(!candidate.isActive || !candidate.isValid) ? ' (inactive or invalid)' : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-slate-500">
                The chosen workflow runs once for every failed or timed-out execution of this workflow, with the failure details as its trigger data. It must be valid and active, and belong to the same organization. A failing error workflow never triggers another one.
              </p>
            </div>

            <div className="flex items-center justify-between rounded-md border border-slate-200 p-3">
              <div className="space-y-0.5">
                <Label htmlFor="notify-slack" className="text-sm">Send Slack failure alerts</Label>
                <p className="text-xs text-slate-500">Uses the organization&apos;s Slack integration. Turn off if the error workflow already handles notifications.</p>
              </div>
              <Switch id="notify-slack" checked={notifySlack} onCheckedChange={setNotifySlack} />
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={() => { void save() }} disabled={loading || saving}>
            {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            Save settings
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
