'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { OctagonX, Play } from 'lucide-react'
import { api } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

interface PauseState { paused: boolean; pausedAt: string | null; reason: string | null }
interface PauseResult extends PauseState { cancelled?: number; cancelFailed?: number; remaining?: number }

/** Emergency stop for the whole organization: nothing starts or resumes until an owner or admin resumes it. */
export function AutomationPauseCard({ orgId, canManage }: { orgId: string; canManage: boolean }) {
  const [state, setState] = useState<PauseState | null>(null)
  const [reason, setReason] = useState('')
  const [cancelActive, setCancelActive] = useState(true)
  const [busy, setBusy] = useState(false)
  const path = `/api/v1/organizations/${orgId}/automation-pause`

  const load = useCallback(async () => {
    const response = await api.get<PauseState>(path)
    if (response.success && response.data) setState(response.data)
  }, [path])
  useEffect(() => { void load().catch(() => {}) }, [load])

  async function pause() {
    setBusy(true)
    try {
      const response = await api.post<PauseResult>(path, { reason, cancelActive })
      if (!response.success || !response.data) throw new Error(response.success ? 'No response' : response.error)
      setState(response.data)
      const { cancelled = 0, cancelFailed = 0, remaining = 0 } = response.data
      toast.success(cancelActive ? `Automation paused. ${cancelled} active run${cancelled === 1 ? '' : 's'} cancelled.` : 'Automation paused.')
      if (cancelFailed > 0 || remaining > 0) toast.warning(`${cancelFailed + remaining} active run${cancelFailed + remaining === 1 ? ' is' : 's are'} still going. Press Pause again to finish cancelling them.`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not pause automation')
    } finally { setBusy(false) }
  }

  async function resume() {
    setBusy(true)
    try {
      const response = await api.delete<PauseState>(path)
      if (!response.success) throw new Error(response.error)
      setState({ paused: false, pausedAt: null, reason: null })
      toast.success('Automation resumed. Waiting runs will start again.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not resume automation')
    } finally { setBusy(false) }
  }

  const paused = state?.paused === true
  return (
    <Card className={paused ? 'border-destructive' : undefined}>
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2"><OctagonX className="h-5 w-5" aria-hidden /> Emergency stop</CardTitle>
        <CardDescription>
          {paused
            ? `Automation is paused${state?.pausedAt ? ` since ${new Date(state.pausedAt).toLocaleString()}` : ''}${state?.reason ? `: ${state.reason}` : ''}. Nothing starts or resumes, including AI agents.`
            : 'Stops every workflow and AI agent in this organization from starting. Use it if something is misbehaving. You can resume at any time.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!canManage ? <p className="text-sm text-muted-foreground">Only owners and admins can pause or resume automation.</p> : paused ? (
          <Button onClick={resume} disabled={busy}><Play className="h-4 w-4 mr-2" aria-hidden />{busy ? 'Resuming…' : 'Resume automation'}</Button>
        ) : (
          <>
            <div className="space-y-2">
              <Label htmlFor="pause-reason">Reason (optional)</Label>
              <Input id="pause-reason" value={reason} maxLength={300} onChange={e => setReason(e.target.value)} placeholder="For example: sending duplicate emails" />
            </div>
            <div className="flex items-center gap-2">
              <Checkbox id="pause-cancel" checked={cancelActive} onCheckedChange={v => setCancelActive(v === true)} />
              <Label htmlFor="pause-cancel">Also cancel runs that are active right now</Label>
            </div>
            <Button variant="destructive" onClick={pause} disabled={busy}>{busy ? 'Pausing…' : 'Pause all automation'}</Button>
          </>
        )}
      </CardContent>
    </Card>
  )
}
