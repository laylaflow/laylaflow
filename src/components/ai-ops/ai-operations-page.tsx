'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Activity, AlertTriangle, CheckCircle2, Clock3, RefreshCw, Search, ShieldCheck, Zap } from 'lucide-react'
import { toast } from 'sonner'
import { api, ApiClientError } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'

type IncidentStatus = 'diagnosed' | 'pending_review' | 'approved' | 'rejected' | 'applied' | 'stale' | 'expired'
type Incident = {
  id: string
  executionId: string
  workflowId: string
  workflowName: string
  executionStatus: string
  status: IncidentStatus
  baseWorkflowVersion: number
  proposalSha256: string | null
  proposalDiff: Array<{ nodeId: string; path: string; before: unknown; after: unknown; rationale: string }>
  diagnosis: { summary?: string; likelyCause?: string; confidence?: string }
  reviewNote: string | null
  appliedVersion: number | null
  outcomeStatus: 'awaiting_verification' | 'succeeded' | 'failed' | 'timed_out' | 'cancelled' | null
  outcomeExecutionId: string | null
  outcomeRecordedAt: string | null
  createdAt: string
}

const FILTERS: Array<{ value: 'all' | IncidentStatus; label: string }> = [
  { value: 'all', label: 'All recent' },
  { value: 'pending_review', label: 'Needs review' },
  { value: 'approved', label: 'Approved' },
  { value: 'applied', label: 'Applied' },
  { value: 'stale', label: 'Stale' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'diagnosed', label: 'Advisory only' },
  { value: 'expired', label: 'Expired' },
]

type DecisionProposal = {
  id: string
  workflowId: string
  workflowName: string
  nodeId: string
  nodeLabel: string
  nodeType: string
  decisionValue: string
  occurrences: number
  windowTotal: number
  status: string
  createdAt: string
}

function relativeDate(value: string): string {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString() : 'Unknown date'
}

function statusVariant(status: IncidentStatus): 'default' | 'secondary' | 'outline' | 'destructive' {
  if (status === 'pending_review') return 'default'
  if (status === 'applied') return 'secondary'
  if (status === 'stale' || status === 'expired' || status === 'rejected') return 'destructive'
  return 'outline'
}

export default function AiOperationsPage() {
  const navigate = useAppStore(state => state.navigate)
  const selectExecution = useAppStore(state => state.selectExecution)
  const selectWorkflow = useAppStore(state => state.selectWorkflow)
  const user = useAppStore(state => state.user)
  const [incidents, setIncidents] = useState<Incident[]>([])
  const [decisions, setDecisions] = useState<DecisionProposal[]>([])
  const [decisionsLoading, setDecisionsLoading] = useState(true)
  const [decisionBusyId, setDecisionBusyId] = useState<string | null>(null)
  const [filter, setFilter] = useState<'all' | IncidentStatus>('all')
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const requestSequence = useRef(0)

  const load = useCallback(async (quiet = false) => {
    const requestId = ++requestSequence.current
    if (quiet) setRefreshing(true)
    else setLoading(true)
    setError('')
    try {
      const response = await api.get<Incident[]>('/api/v1/ai/executions/incidents')
      if (requestId !== requestSequence.current) return
      if (!response.success) throw new Error(response.error || 'Could not load AI operations incidents')
      setIncidents(response.data || [])
    } catch (cause) {
      if (requestId !== requestSequence.current) return
      const message = cause instanceof ApiClientError ? cause.message : cause instanceof Error ? cause.message : 'Could not load AI operations incidents'
      setError(message)
      if (!quiet) setIncidents([])
    } finally {
      if (requestId === requestSequence.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [])

  useEffect(() => {
    void load()
    return () => { requestSequence.current += 1 }
  }, [load])

  const loadDecisions = useCallback(async () => {
    setDecisionsLoading(true)
    try {
      const response = await api.get<DecisionProposal[]>('/api/v1/ai/decisions?status=pending')
      if (!response.success) throw new Error(response.error || 'Could not load deterministic replacements')
      setDecisions(response.data || [])
    } catch (cause) {
      const message = cause instanceof ApiClientError ? cause.message : cause instanceof Error ? cause.message : 'Could not load deterministic replacements'
      toast.error(message)
      setDecisions([])
    } finally {
      setDecisionsLoading(false)
    }
  }, [])

  useEffect(() => { void loadDecisions() }, [loadDecisions])

  const applyDecision = async (proposal: DecisionProposal) => {
    setDecisionBusyId(proposal.id)
    try {
      const response = await api.post(`/api/v1/ai/decisions/${proposal.id}/apply`, {})
      if (!response.success) throw new Error(response.error || 'Could not apply the replacement')
      toast.success(`"${proposal.nodeLabel}" now runs deterministically — no model calls on this step`)
      await Promise.all([loadDecisions(), load(true)])
    } catch (cause) {
      toast.error(cause instanceof ApiClientError ? cause.message : cause instanceof Error ? cause.message : 'Could not apply the replacement')
    } finally {
      setDecisionBusyId(null)
    }
  }

  const dismissDecision = async (proposal: DecisionProposal) => {
    setDecisionBusyId(proposal.id)
    try {
      const response = await api.patch(`/api/v1/ai/decisions/${proposal.id}`, { status: 'dismissed' })
      if (!response.success) throw new Error(response.error || 'Could not dismiss the suggestion')
      toast.success('Suggestion dismissed')
      await loadDecisions()
    } catch (cause) {
      toast.error(cause instanceof ApiClientError ? cause.message : cause instanceof Error ? cause.message : 'Could not dismiss the suggestion')
    } finally {
      setDecisionBusyId(null)
    }
  }

  const openWorkflow = (workflowId: string) => {
    selectWorkflow(workflowId)
    navigate('canvas')
  }

  const counts = useMemo(() => ({
    total: incidents.length,
    pending: incidents.filter(item => item.status === 'pending_review').length,
    approved: incidents.filter(item => item.status === 'approved').length,
    applied: incidents.filter(item => item.status === 'applied').length,
    stale: incidents.filter(item => item.status === 'stale').length,
  }), [incidents])

  const visible = useMemo(() => {
    const query = search.trim().toLowerCase()
    return incidents.filter(item => {
      const matchesStatus = filter === 'all' || item.status === filter
      const matchesSearch = !query || item.workflowName.toLowerCase().includes(query)
        || item.executionId.toLowerCase().includes(query)
        || String(item.diagnosis?.summary || '').toLowerCase().includes(query)
      return matchesStatus && matchesSearch
    })
  }, [incidents, filter, search])

  const openExecution = (executionId: string) => {
    selectExecution(executionId)
    navigate('execution-detail')
  }

  const isReviewer = user?.role === 'owner' || user?.role === 'admin'

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <Activity className="size-6 text-indigo-600" />
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">AI Operations</h1>
          </div>
          <p className="mt-1 max-w-3xl text-sm text-slate-500">
            Investigate failed runs, review bounded workflow repair proposals, and track every decision through application.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {isReviewer ? 'Organization-wide incident visibility.' : 'Showing incidents you diagnosed. Owners and admins can review and apply approved repairs.'}
          </p>
        </div>
        <Button variant="outline" onClick={() => void load(true)} disabled={loading || refreshing}>
          <RefreshCw className={`mr-2 size-4 ${refreshing ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {error && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Card><CardContent className="flex items-center gap-3 p-4"><Activity className="size-5 text-slate-500" /><div><p className="text-2xl font-semibold tabular-nums">{counts.total}</p><p className="text-xs text-slate-500">Recent incidents (max 100)</p></div></CardContent></Card>
        <Card><CardContent className="flex items-center gap-3 p-4"><Clock3 className="size-5 text-amber-600" /><div><p className="text-2xl font-semibold tabular-nums">{counts.pending}</p><p className="text-xs text-slate-500">Awaiting review</p></div></CardContent></Card>
        <Card><CardContent className="flex items-center gap-3 p-4"><ShieldCheck className="size-5 text-indigo-600" /><div><p className="text-2xl font-semibold tabular-nums">{counts.approved}</p><p className="text-xs text-slate-500">Approved repairs</p></div></CardContent></Card>
        <Card><CardContent className="flex items-center gap-3 p-4"><CheckCircle2 className="size-5 text-emerald-600" /><div><p className="text-2xl font-semibold tabular-nums">{counts.applied}</p><p className="text-xs text-slate-500">Repairs applied</p></div></CardContent></Card>
        <Card><CardContent className="flex items-center gap-3 p-4"><AlertTriangle className="size-5 text-orange-600" /><div><p className="text-2xl font-semibold tabular-nums">{counts.stale}</p><p className="text-xs text-slate-500">Stale proposals</p></div></CardContent></Card>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Incident and repair queue</CardTitle>
          <CardDescription>Diagnosis evidence is retained per execution. Workflow changes require owner/admin approval and a version-fenced apply action.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="relative min-w-0 flex-1 lg:max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-slate-400" />
              <Input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search workflow, execution, diagnosis…" className="pl-9" />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {FILTERS.map(item => (
                <Button key={item.value} size="sm" variant={filter === item.value ? 'default' : 'outline'} onClick={() => setFilter(item.value)}>{item.label}</Button>
              ))}
            </div>
          </div>

          {loading ? (
            <div className="py-12 text-center text-sm text-slate-500">Loading incident history…</div>
          ) : visible.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-6 py-12 text-center">
              <Activity className="mx-auto size-8 text-slate-400" />
              <p className="mt-3 font-medium text-slate-800">{incidents.length ? 'No incidents match this filter' : 'No AI incidents recorded yet'}</p>
              <p className="mt-1 text-sm text-slate-500">{incidents.length ? 'Change the filter or search term.' : 'Open a failed execution and run AI Diagnose to create an evidence-backed incident record.'}</p>
              <Button className="mt-4" variant="outline" onClick={() => navigate('execution-history')}>Open executions</Button>
            </div>
          ) : (
            <div className="space-y-3">
              {visible.map(incident => (
                <div key={incident.id} className="rounded-lg border border-slate-200 bg-white p-4 transition-colors hover:border-indigo-200">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-semibold text-slate-900">{incident.workflowName}</h3>
                        <Badge variant={statusVariant(incident.status)}>{incident.status.replace('_', ' ')}</Badge>
                        <Badge variant="outline">Execution {incident.executionStatus}</Badge>
                      </div>
                      <p className="mt-1 break-all font-mono text-xs text-slate-500">{incident.executionId}</p>
                      <p className="mt-2 text-sm text-slate-700">{incident.diagnosis?.summary || 'No diagnosis summary recorded.'}</p>
                      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                        <span>{relativeDate(incident.createdAt)}</span>
                        <span>Base workflow v{incident.baseWorkflowVersion}</span>
                        <span>{incident.proposalDiff.length} proposed config change{incident.proposalDiff.length === 1 ? '' : 's'}</span>
                        {incident.appliedVersion && <span className="font-medium text-emerald-700">Applied in workflow v{incident.appliedVersion}</span>}
                        {incident.outcomeStatus && <span>Repair outcome: {incident.outcomeStatus.replace(/_/g, ' ')}</span>}
                        {incident.outcomeRecordedAt && <span>Outcome recorded {relativeDate(incident.outcomeRecordedAt)}</span>}
                      </div>
                    </div>
                    <Button size="sm" variant="outline" className="shrink-0" disabled={incident.executionStatus === 'unknown'} onClick={() => openExecution(incident.executionId)}>
                      {incident.executionStatus === 'unknown' ? 'Execution deleted' : incident.status === 'pending_review' ? 'Review proposal' : 'Open execution'}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Zap className="size-4 text-violet-600" />
            Deterministic replacements ({decisions.length})
          </CardTitle>
          <CardDescription>
            When an AI step keeps reaching the same decision, lay offers to pin that answer: the step stops calling the model and costs zero
            tokens. Applying pins it on a new workflow version; the decision is recorded here.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {decisionsLoading ? (
            <div className="py-8 text-center text-sm text-slate-500">Scanning recent runs for repeating decisions…</div>
          ) : decisions.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-6 py-8 text-center">
              <Zap className="mx-auto size-7 text-slate-400" />
              <p className="mt-2 font-medium text-slate-800">No repeating decisions right now</p>
              <p className="mt-1 text-sm text-slate-500">
                When an AI step returns the same answer run after run, the offer to replace it with a pinned, zero-token step appears here.
              </p>
            </div>
          ) : (
            decisions.map(proposal => (
              <div key={proposal.id} className="rounded-lg border border-slate-200 bg-white p-4 transition-colors hover:border-violet-200">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-semibold text-slate-900">{proposal.workflowName}</h3>
                      <Badge variant="outline">Step: {proposal.nodeLabel || proposal.nodeId}</Badge>
                      <Badge variant="secondary">{proposal.nodeType === 'ai_agent' ? 'AI Agent' : 'AI Completion'}</Badge>
                    </div>
                    <p className="mt-2 text-sm text-slate-700">
                      This step produced the same answer in <span className="font-semibold">{proposal.occurrences} of the last {proposal.windowTotal} runs</span>:
                      <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-800 break-all">
                        {proposal.decisionValue.length > 160 ? `${proposal.decisionValue.slice(0, 160)}…` : proposal.decisionValue}
                      </span>
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      Pinning stops the model calls on this step — the answer is already known, so it costs zero tokens. Recorded {relativeDate(proposal.createdAt)}.
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button size="sm" variant="outline" onClick={() => openWorkflow(proposal.workflowId)}>
                      Open workflow
                    </Button>
                    <Button size="sm" variant="outline" disabled={decisionBusyId === proposal.id} onClick={() => void dismissDecision(proposal)}>
                      Dismiss
                    </Button>
                    {isReviewer && (
                      <Button size="sm" disabled={decisionBusyId === proposal.id} onClick={() => void applyDecision(proposal)}>
                        Pin the answer
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  )
}
