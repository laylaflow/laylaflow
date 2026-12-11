'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatDistanceToNow } from 'date-fns'
import { AlertTriangle, CheckCircle2, Clock3, Copy, Download, ExternalLink, Loader2, RefreshCw, ShieldCheck, XCircle } from 'lucide-react'
import { api, ApiClientError } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { toast } from 'sonner'
import { usePendingMcpRequests } from '@/lib/use-pending-mcp-requests'
import { McpRunRequestsCard } from '@/components/approvals/mcp-run-requests-card'

type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'needs_review' | 'expired' | 'cancelled'
type ApprovalActionPreview = { nodeId: string; type: string; label: string; operation?: string; method?: string; argumentsPreview?: string; argumentsTruncated?: boolean }
type ApprovalSocialPreview = { approval_id: string; run_id: string; node_id: string; platform: string; account_handle: string; editable_fields: { caption: string; media_url?: string }; constraints: { max_chars: number; aspect_ratio_valid: boolean } }
type ManualHandoffRequest = { type: 'social'; platform: string; action: string; recipient?: string; instructions?: string; account_handle?: string; caption?: string; media_url?: string; deep_link?: string; approval_url?: string }
type Approval = {
  id: string
  execution_id: string
  node_id: string
  status: ApprovalStatus
  message: string
  request_data?: { downstreamActions?: ApprovalActionPreview[]; preview_metadata?: ApprovalSocialPreview; manual_handoff?: ManualHandoffRequest; [key: string]: unknown }
  requested_by: string | null
  approver_id: string | null
  self_approved?: boolean
  requestedByYou?: boolean
  soleReviewer?: boolean
  expires_at: string | null
  resolved_at: string | null
  created_at: string
  execution: {
    id: string
    projectId: string
    projectName: string
    workflowName: string
    createdAt: string
    triggeredBy: string
    executionStatus: string
    currentNodeId: string | null
  }
}

type Decision = 'approved' | 'rejected' | 'needs_review'

const STATUS_LABELS: Record<ApprovalStatus, string> = {
  pending: 'Awaiting review', approved: 'Approved', rejected: 'Rejected', needs_review: 'Needs review', expired: 'Expired', cancelled: 'Cancelled',
}

function relativeTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return formatDistanceToNow(date, { addSuffix: true })
}

export default function ApprovalInboxPage() {
  const user = useAppStore(s => s.user)
  const navigate = useAppStore(s => s.navigate)
  const handoffId = useAppStore(s => s.currentPageParams.handoffId)
  const isAdmin = user?.role === 'owner' || user?.role === 'admin'
  const canCompleteHandoffs = ['owner', 'admin', 'member'].includes(user?.role || '')
  const pendingMcp = usePendingMcpRequests(isAdmin)
  const [status, setStatus] = useState<'pending' | 'resolved'>('pending')
  const [approvals, setApprovals] = useState<Approval[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Approval | null>(null)
  const [decision, setDecision] = useState<Decision>('approved')
  const [comment, setComment] = useState('')
  const [socialCaption, setSocialCaption] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const load = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true)
    else setLoading(true)
    setError(null)
    try {
      const query = status === 'pending' ? 'pending' : 'approved,rejected,expired,cancelled'
      if (status === 'pending') {
        const response = await api.get<Approval[]>(`/api/v1/approvals?status=${query}`)
        if (!response.success) throw new Error(response.error)
        setApprovals(response.data || [])
      } else {
        const settled = await Promise.all(['approved', 'rejected', 'needs_review', 'expired', 'cancelled'].map(async value => {
          const response = await api.get<Approval[]>(`/api/v1/approvals?status=${value}`)
          if (!response.success) throw new Error(response.error)
          return response.data || []
        }))
        setApprovals(settled.flat().sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, 100))
      }
    } catch (err) {
      const message = err instanceof ApiClientError ? err.message : err instanceof Error ? err.message : 'Could not load approvals'
      setError(message)
      setApprovals([])
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [status])

  useEffect(() => { void load() }, [load])

  const pendingCount = useMemo(() => approvals.filter(item => item.status === 'pending').length, [approvals])

  const openDecision = (approval: Approval, nextDecision: Decision) => {
    setSelected(approval)
    setDecision(nextDecision)
    setComment('')
    setSocialCaption(approval.request_data?.preview_metadata?.editable_fields?.caption || '')
  }

  const openedHandoffRef = useRef<string | null>(null)
  useEffect(() => {
    if (!handoffId || loading || error || openedHandoffRef.current === handoffId) return
    const target = approvals.find(item => item.id === handoffId && item.status === 'pending' && item.request_data?.manual_handoff?.type === 'social')
    openedHandoffRef.current = handoffId
    if (!target) {
      toast.error('This hand-off is unavailable, expired, or has already been completed.')
      return
    }
    setSelected(target)
    setDecision('approved')
    setComment('')
    setSocialCaption(target.request_data?.preview_metadata?.editable_fields?.caption || '')
  }, [approvals, loading, error, handoffId])

  const resolve = async () => {
    if (!selected || submitting) return
    const preview = selected.request_data?.preview_metadata
    if (preview && !socialCaption.trim()) { toast.error('Post text cannot be empty'); return }
    if (preview && socialCaption.length > preview.constraints.max_chars) { toast.error(`Caption exceeds the ${preview.constraints.max_chars} character limit`); return }
    const responseData: Record<string, unknown> = {}
    if (preview) responseData.caption = socialCaption
    if (comment.trim()) responseData.comment = comment.trim().slice(0, preview ? 500 : 4000)
    setSubmitting(true)
    try {
      const response = await api.patch<{ approval: Approval; resumed: boolean; resumePendingRecovery?: boolean }>(
        `/api/v1/approvals/${encodeURIComponent(selected.id)}`,
        { status: decision, responseData },
      )
      if (!response.success) throw new Error(response.error)
      if (decision === 'rejected') {
        toast.success('Approval rejected. The workflow has been stopped safely.')
      } else if (decision === 'needs_review') {
        toast.success('Sent for review. Workflow resuming on the review branch.')
      } else if (selected.request_data?.manual_handoff?.type === 'social') {
        toast.success('Marked as posted. Workflow resuming.')
      } else if (response.data?.resumePendingRecovery) {
        toast.success('Approval recorded. Workflow resume is queued for automatic recovery.')
      } else {
        toast.success('Approval recorded. Workflow resuming.')
      }
      setSelected(null)
      await load(true)
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : err instanceof Error ? err.message : 'Could not resolve approval')
    } finally {
      setSubmitting(false)
    }
  }

  const selectedPreview = selected?.request_data?.preview_metadata
  // A revision loop: this approval node carries a rejected edge, so a
  // rejection sends the work back for changes instead of ending the run.
  const selectedRejectionLoop = Boolean(selected?.request_data?.rejected_loop)
  const selectedManualHandoff = selected?.request_data?.manual_handoff?.type === 'social' ? selected.request_data.manual_handoff : null

  if (!canCompleteHandoffs) {
    return <Alert variant="destructive"><ShieldCheck className="size-4" /><AlertTitle>Approval access restricted</AlertTitle><AlertDescription>Only organization members can open manual hand-offs. Owners and admins can also review workflow approvals.</AlertDescription></Alert>
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2"><ShieldCheck className="size-6 text-emerald-600" /><h1 className="text-2xl font-bold text-slate-900">{isAdmin ? 'Approval inbox' : 'Manual hand-offs'}</h1></div>
          <p className="mt-1 max-w-2xl text-sm text-slate-500">{isAdmin ? 'Review workflow actions before they continue. Rejected approvals stop the execution; decisions are recorded against the organization and execution.' : 'Complete the requested action in the social app, then mark it as posted to resume the workflow.'}</p>
        </div>
        <Button variant="outline" onClick={() => void load(true)} disabled={refreshing || loading}><RefreshCw className={`mr-2 size-4 ${refreshing ? 'animate-spin' : ''}`} />Refresh</Button>
      </div>
      {isAdmin && <EmailDigestSwitch />}

      <div className="grid gap-3 sm:grid-cols-3">
        <Card><CardContent className="flex items-center gap-3 p-4"><Clock3 className="size-5 text-amber-600" /><div><div className="text-2xl font-semibold">{status === 'pending' ? pendingCount : approvals.length}</div><div className="text-xs text-slate-500">{status === 'pending' ? 'Pending approvals' : 'Recorded decisions'}</div></div></CardContent></Card>
        <Card><CardContent className="flex items-center gap-3 p-4"><CheckCircle2 className="size-5 text-emerald-600" /><div><div className="text-sm font-semibold">Approval required</div><div className="text-xs text-slate-500">Side effects wait for a decision</div></div></CardContent></Card>
        <Card><CardContent className="flex items-center gap-3 p-4"><XCircle className="size-5 text-rose-600" /><div><div className="text-sm font-semibold">Rejection is terminal</div><div className="text-xs text-slate-500">Downstream nodes will not run</div></div></CardContent></Card>
      </div>

      {pendingMcp.count > 0 && (
        <Card className="border-amber-200 bg-amber-50/50" data-testid="mcp-pending-card">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base"><Clock3 className="size-4 text-amber-600" />MCP tool requests waiting ({pendingMcp.count})</CardTitle>
            <CardDescription>These call external MCP servers and change data. Open the server to read the exact arguments before you decide.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {pendingMcp.items.map(item => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-white p-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2"><span className="font-mono text-sm font-medium">{item.toolName}</span>{item.proposedByAgent && <Badge variant="secondary" className="text-[10px]">Proposed by AI agent</Badge>}{item.requestedByYou && <Badge variant="outline" className="text-[10px]">{pendingMcp.soleReviewer === false ? 'You queued this: needs another reviewer' : 'You queued this'}</Badge>}</div>
                  <div className="text-xs text-slate-500">{item.serverName} · requested {relativeTime(item.createdAt)} · expires {relativeTime(item.expiresAt)}</div>
                </div>
                <Button size="sm" variant="outline" onClick={() => navigate('mcp-servers', { serverId: item.serverId })}>Review</Button>
              </div>
            ))}
            {pendingMcp.count > pendingMcp.items.length && <p className="text-xs text-slate-500">Showing the newest {pendingMcp.items.length}. Open MCP Servers to see the rest.</p>}
          </CardContent>
        </Card>
      )}

      {isAdmin && <McpRunRequestsCard />}

      {error && <Alert variant="destructive"><AlertTriangle className="size-4" /><AlertTitle>Could not load approvals</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}

      <Tabs value={status} onValueChange={value => setStatus(value as 'pending' | 'resolved')}>
        <TabsList><TabsTrigger value="pending">Pending</TabsTrigger><TabsTrigger value="resolved">Decision history</TabsTrigger></TabsList>
        <TabsContent value="pending" className="space-y-3">
          {loading ? <div className="flex items-center justify-center py-16 text-sm text-slate-500"><Loader2 className="mr-2 size-4 animate-spin" />Loading approvals…</div> : approvals.length === 0 ? (
            <Card><CardContent className="flex flex-col items-center py-16 text-center"><CheckCircle2 className="mb-3 size-10 text-emerald-500" /><h2 className="font-semibold text-slate-900">You’re all caught up</h2><p className="mt-1 text-sm text-slate-500">No pending approvals were found for this organization.</p></CardContent></Card>
          ) : approvals.map(approval => <ApprovalCard key={approval.id} approval={approval} onDecision={openDecision} />)}
        </TabsContent>
        <TabsContent value="resolved" className="space-y-3">
          {loading ? <div className="flex items-center justify-center py-16 text-sm text-slate-500"><Loader2 className="mr-2 size-4 animate-spin" />Loading decision history…</div> : approvals.length === 0 ? (
            <Card><CardContent className="py-12 text-center text-sm text-slate-500">No approval decisions yet.</CardContent></Card>
          ) : approvals.map(approval => <ApprovalCard key={approval.id} approval={approval} />)}
        </TabsContent>
      </Tabs>

      <Dialog open={Boolean(selected)} onOpenChange={open => { if (!open && !submitting) setSelected(null) }}>
        <DialogContent className={selectedPreview ? 'max-w-xl' : undefined}>
          <DialogHeader>
            <DialogTitle>{selectedManualHandoff ? (decision === 'approved' ? 'Mark this action as posted?' : 'Cancel this hand-off?') : (decision === 'approved' ? 'Approve workflow action?' : selectedRejectionLoop ? 'Send back for changes?' : 'Reject and stop workflow?')}</DialogTitle>
            <DialogDescription>
              {decision === 'approved'
                ? (selectedManualHandoff ? 'Confirm that you completed the action in the social app. This one-time decision resumes the workflow.' : 'Approval resumes the paused workflow. Downstream actions may perform external side effects.')
                : (selectedRejectionLoop
                  ? 'Your note goes back to the drafting steps and the run revises its work with your feedback. Rejections stop looping after the step\'s revision cap, then the run ends.'
                  : 'Rejection is terminal for this execution. Downstream actions will not run.')}
            </DialogDescription>
          </DialogHeader>
          {selectedPreview && <div className="rounded-xl border bg-white p-4 shadow-sm" data-testid="social-approval-preview">
            <div className="mb-3 flex items-center justify-between gap-3"><div className="min-w-0"><p className="text-sm font-semibold text-slate-900">{selectedPreview.account_handle || 'Connected social account'}</p><p className="text-xs text-slate-500">Post preview · {selectedPreview.platform.toUpperCase()}</p></div>{selectedPreview.editable_fields.media_url && <Badge variant="outline">{selectedPreview.constraints.aspect_ratio_valid ? 'Aspect ratio valid' : 'Check media ratio'}</Badge>}</div>
            {selectedPreview.editable_fields.media_url?.startsWith('https://') && <img src={selectedPreview.editable_fields.media_url} alt="Attached social media" className="mb-3 max-h-64 w-full rounded-lg object-contain" />}
            <Textarea aria-label="Edit social post caption" value={socialCaption} onChange={event => setSocialCaption(event.target.value)} maxLength={selectedPreview.constraints.max_chars} rows={6} />
            <div className="mt-2 flex justify-end text-xs tabular-nums text-slate-500">{socialCaption.length} / {selectedPreview.constraints.max_chars} characters</div>
          </div>}
          <div className="space-y-2"><label htmlFor="approval-comment" className="text-sm font-medium">{decision === 'rejected' && selectedRejectionLoop ? 'Feedback for the drafting steps' : 'Decision note (optional)'}</label><Textarea id="approval-comment" value={comment} onChange={event => setComment(event.target.value)} maxLength={selectedPreview ? 500 : 4000} placeholder={decision === 'rejected' && selectedRejectionLoop ? 'Describe what should change — the drafting steps receive this note.' : 'Add context for the audit trail…'} /></div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSelected(null)} disabled={submitting}>Cancel</Button>
            <Button variant={decision === 'rejected' ? 'destructive' : decision === 'needs_review' ? 'outline' : 'default'} onClick={() => void resolve()} disabled={submitting}>
              {submitting && <Loader2 className="size-4 animate-spin" />}{decision === 'approved' ? (selectedManualHandoff ? 'Mark as Posted & resume' : 'Approve & resume') : decision === 'needs_review' ? 'Send for review & resume' : (selectedManualHandoff ? 'Cancel hand-off' : selectedRejectionLoop ? 'Reject & send back' : 'Reject & stop')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

interface DigestSettings { emailEnabled: boolean; emailConfigured: boolean }

/** The reviewer's own switch for the hourly "items are waiting" email. Counts and a link only. */
function EmailDigestSwitch() {
  const [settings, setSettings] = useState<DigestSettings | null>(null)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let cancelled = false
    const t = setTimeout(async () => {
      try { const r = await api.get<DigestSettings>('/api/v1/review-notifications'); if (!cancelled && r.success && r.data) setSettings(r.data) } catch { /* the switch stays hidden */ }
    }, 0)
    return () => { cancelled = true; clearTimeout(t) }
  }, [])
  if (!settings) return null
  const change = async (emailEnabled: boolean) => {
    setSaving(true)
    const previous = settings
    setSettings({ ...settings, emailEnabled })
    try {
      const r = await api.put<DigestSettings>('/api/v1/review-notifications', { emailEnabled })
      if (!r.success) throw new Error(r.error)
    } catch (err) { setSettings(previous); toast.error(err instanceof Error ? err.message : 'Could not save') }
    finally { setSaving(false) }
  }
  return <div className="flex items-start gap-3 rounded-lg border bg-white p-3">
    <Switch id="review-email-digest" checked={settings.emailEnabled} onCheckedChange={v => void change(v)} disabled={saving} aria-describedby="review-email-digest-help" />
    <div className="min-w-0 text-sm"><label htmlFor="review-email-digest" className="font-medium text-slate-800">Email me when items are waiting for my review</label>
      <p id="review-email-digest-help" className="text-xs text-slate-500">At most one email an hour, with a count and a link only. {settings.emailConfigured ? '' : 'Email sending is not set up for this app yet, so none are sent.'}</p></div>
  </div>
}

function ApprovalCard({ approval, onDecision }: { approval: Approval; onDecision?: (approval: Approval, decision: Decision) => void }) {
  const actionPreview = Array.isArray(approval.request_data?.downstreamActions) ? approval.request_data.downstreamActions : []
  const socialPreview = approval.request_data?.preview_metadata
  const handoff = approval.request_data?.manual_handoff
  const isManualHandoff = handoff?.type === 'social'
  const caption = String(handoff?.caption || socialPreview?.editable_fields.caption || '')
  const mediaUrl = String(handoff?.media_url || socialPreview?.editable_fields.media_url || '')
  const deepLink = String(handoff?.deep_link || '')
  const pending = approval.status === 'pending'
  const expired = Boolean(approval.expires_at && Date.parse(approval.expires_at) <= Date.now())

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1">
            <CardTitle className="text-base">{approval.execution.workflowName}</CardTitle>
            <CardDescription>{approval.execution.projectName} · Execution {approval.execution.id}</CardDescription>
          </div>
          <Badge variant={approval.status === 'approved' ? 'default' : approval.status === 'pending' ? 'secondary' : 'outline'}>{expired && pending ? 'Expired — refresh required' : STATUS_LABELS[approval.status]}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="whitespace-pre-wrap text-sm text-slate-700">{approval.message || 'This workflow requires human approval before continuing.'}</p>
        {socialPreview && <div className="rounded-lg border bg-white p-3" data-testid="social-approval-card"><div className="mb-2 flex items-center justify-between gap-2"><div className="min-w-0"><p className="text-sm font-semibold text-slate-800">{socialPreview.account_handle || 'Connected social account'}</p><p className="text-xs text-slate-500">{socialPreview.platform.toUpperCase()} · {socialPreview.editable_fields.caption.length} / {socialPreview.constraints.max_chars} characters</p></div><Badge variant="outline">{isManualHandoff ? 'Manual preview' : 'Post preview'}</Badge></div>{socialPreview.editable_fields.media_url?.startsWith('https://') && <img src={socialPreview.editable_fields.media_url} alt="Attached social media" className="mb-2 max-h-48 w-full rounded object-contain" />}<p className="whitespace-pre-wrap break-words text-sm text-slate-700">{socialPreview.editable_fields.caption || 'No caption required for this action.'}</p></div>}
        {isManualHandoff && <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 space-y-2" data-testid="manual-handoff-card">
          <div className="flex items-center gap-2"><Badge variant="outline">Manual hand-off</Badge><span className="text-xs font-medium text-slate-700">{String(handoff?.platform || '').toUpperCase()}</span></div>
          <p className="text-sm font-semibold text-slate-800">{String(handoff?.action || 'Complete this action manually')}</p>
          {handoff?.recipient && <p className="text-xs text-slate-600">Recipient: {String(handoff.recipient)}</p>}
          {handoff?.instructions && <p className="whitespace-pre-wrap text-sm text-slate-700">{String(handoff.instructions)}</p>}
          {caption && <p className="whitespace-pre-wrap break-words rounded bg-white p-2 text-sm text-slate-700">{caption}</p>}
          <div className="flex flex-wrap gap-2">
            {caption && <Button size="sm" variant="outline" onClick={() => { if (!navigator.clipboard) { toast.error('Clipboard is not available'); return } void navigator.clipboard.writeText(caption).then(() => toast.success('Text copied')).catch(() => toast.error('Could not copy text')) }}><Copy className="mr-2 size-3.5" />Copy Text</Button>}
            {mediaUrl.startsWith('https://') && <Button size="sm" variant="outline" asChild><a href={mediaUrl} download target="_blank" rel="noopener noreferrer"><Download className="mr-2 size-3.5" />Download Media</a></Button>}
            {deepLink && <Button size="sm" variant="outline" asChild><a href={deepLink}><ExternalLink className="mr-2 size-3.5" />Open {String(handoff?.platform || 'app')}</a></Button>}
          </div>
        </div>}
        {actionPreview.length > 0 && <div className="rounded-lg border bg-slate-50 p-3"><div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Next workflow action{actionPreview.length === 1 ? '' : 's'}</div><div className="space-y-2">{actionPreview.map(action => <div key={`${action.nodeId}:${action.type}`} className="flex flex-wrap items-center gap-2 text-sm"><span className="font-medium text-slate-800">{action.label}</span><Badge variant="outline">{action.type}</Badge>{action.operation && <span className="text-xs text-slate-500">{action.operation}</span>}{action.method && <span className="text-xs text-slate-500">{action.method}</span>}{typeof action.argumentsPreview === 'string' && <div className="basis-full"><div className="mb-1 text-xs text-slate-500">Arguments that will be sent. If they change before the step runs, it will not run.</div><pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-white p-2 text-xs">{action.argumentsPreview}{action.argumentsTruncated ? '\n… (shortened for display; the full arguments are what is approved)' : ''}</pre></div>}</div>)}</div></div>}
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500"><span>Requested {relativeTime(approval.created_at)}</span><span>Expires {relativeTime(approval.expires_at)}</span><span>Triggered by {approval.execution.triggeredBy}</span></div>
        {pending && approval.requestedByYou && <p className={approval.soleReviewer ? 'text-xs text-amber-700' : 'text-xs text-slate-600'}>{approval.soleReviewer ? 'You started this run and you are the only owner or admin, so you can approve it. This will be recorded as a self-approval.' : 'You started this run, so another owner or admin must approve it. You can still reject it.'}</p>}
        {!pending && approval.self_approved && <p className="text-xs text-amber-700">Approved by the person who started the run (the only owner or admin).</p>}
        {pending && !expired && onDecision && <div className="flex flex-wrap justify-end gap-2 border-t pt-3"><Button variant="outline" onClick={() => onDecision(approval, 'rejected')}><XCircle className="mr-2 size-4" />Reject</Button><Button variant="outline" onClick={() => onDecision(approval, 'needs_review')}>Needs Review</Button><Button onClick={() => onDecision(approval, 'approved')} disabled={Boolean(approval.requestedByYou && !approval.soleReviewer)} title={approval.requestedByYou && !approval.soleReviewer ? 'Another owner or admin must approve a run you started' : undefined}><CheckCircle2 className="mr-2 size-4" />{isManualHandoff ? 'Mark as Posted' : 'Approve'}</Button></div>}
      </CardContent>
    </Card>
  )
}
