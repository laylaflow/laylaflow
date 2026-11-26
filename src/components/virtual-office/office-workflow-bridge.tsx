'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, Cable, CircleDot, GitBranch, RefreshCw, Webhook, Workflow } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'

type WorkflowDetail = {
  id: string
  definition?: { nodes?: Array<{ id: string; type: string; data?: Record<string, unknown> }>; edges?: Array<{ id: string; source: string; target: string; label?: string }> }
}
type WebhookEndpoint = {
  id: string
  project_id: string
  workflow_id: string
  path: string
  is_active: boolean
  trigger_count: number
  last_triggered_at: string | null
  signature_type?: string
}
type WebhookTestResult = { accepted: boolean; message: string; statusCode: number; executionId: string | null; provider: string; eventType: string; recordedInDeliveryHistory: boolean }

const TESTABLE_WEBHOOK_PROVIDERS = new Set(['hmac_sha256', 'stripe', 'github', 'shopify', 'telegram', 'calendly', 'typeform', 'twilio', 'razorpay', 'bigcommerce', 'mailchimp', 'klaviyo', 'intercom', 'webflow', 'meta'])
type WebhookResponse = { data?: WebhookEndpoint[] }

export function OfficeWorkflowBridge() {
  const workflows = useAppStore(state => state.workflows)
  const selectedWorkflowId = useAppStore(state => state.selectedWorkflowId)
  const selectedProjectId = useAppStore(state => state.selectedProjectId)
  const executions = useAppStore(state => state.executions)
  const nodeExecutions = useAppStore(state => state.nodeExecutions)
  const trackExecution = useAppStore(state => state.trackExecution)
  const selectWorkflow = useAppStore(state => state.selectWorkflow)
  const setSelectedNode = useAppStore(state => state.setSelectedNode)
  const user = useAppStore(state => state.user)
  const canManageTriggers = user?.role === 'owner' || user?.role === 'admin'
  const navigate = useAppStore(state => state.navigate)
  const [detail, setDetail] = useState<WorkflowDetail | null>(null)
  const [endpoints, setEndpoints] = useState<WebhookEndpoint[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [testingEndpointId, setTestingEndpointId] = useState<string | null>(null)
  const [testResultByEndpoint, setTestResultByEndpoint] = useState<Record<string, WebhookTestResult>>({})
  const [testErrorByEndpoint, setTestErrorByEndpoint] = useState<Record<string, string>>({})

  const workflow = useMemo(
    () => workflows.find(item => item.id === selectedWorkflowId) ?? workflows[0] ?? null,
    [workflows, selectedWorkflowId],
  )

  const refresh = useCallback(async (): Promise<WebhookEndpoint[]> => {
    if (!selectedProjectId) return []
    const result = await api.get<WebhookResponse>('/api/v1/webhooks?pageSize=100')
    if (!result.success) throw new Error(result.error)
    return (result.data?.data ?? []).filter(item => item.project_id === selectedProjectId)
  }, [selectedProjectId])

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadError(null)
    setDetail(null)
    setEndpoints([])
    const load = async () => {
      try {
        const tasks: Promise<unknown>[] = [refresh().then(rows => { if (active) setEndpoints(rows) })]
        if (workflow) {
          tasks.push(api.get<WorkflowDetail>(`/api/v1/workflows/${encodeURIComponent(workflow.id)}`).then(result => {
            if (!result.success || !result.data) throw new Error(result.success ? 'Workflow details are unavailable' : result.error)
            if (active) setDetail(result.data)
          }))
        } else {
          setDetail(null)
        }
        await Promise.all(tasks)
      } catch (error) {
        if (active) {
          const message = error instanceof Error ? error.message : 'Could not load workflow connections'
          setLoadError(message)
          toast.error(message)
        }
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => { active = false }
  }, [refresh, workflow?.id, refreshKey])

  const nodes = detail?.definition?.nodes ?? []
  const edges = detail?.definition?.edges ?? []
  const webhookNodes = nodes.filter(node => node.type === 'webhook_trigger')
  const connectedNodes = new Set(edges.flatMap(edge => [edge.source, edge.target])).size
  const linkedEndpoints = workflow ? endpoints.filter(endpoint => endpoint.workflow_id === workflow.id) : []
  const activeEndpoints = linkedEndpoints.filter(endpoint => endpoint.is_active)

  const sendTestEvent = async (endpoint: WebhookEndpoint) => {
    if (!canManageTriggers || !endpoint.is_active || testingEndpointId) return
    setTestingEndpointId(endpoint.id)
    setTestResultByEndpoint(current => { const next = { ...current }; delete next[endpoint.id]; return next })
    setTestErrorByEndpoint(current => { const next = { ...current }; delete next[endpoint.id]; return next })
    try {
      const result = await api.post<WebhookTestResult>(`/api/v1/webhooks/${encodeURIComponent(endpoint.id)}/test-event`, {})
      if (!result.success || !result.data) throw new Error(result.success ? 'Webhook test returned no result' : result.error)
      setTestResultByEndpoint(current => ({ ...current, [endpoint.id]: result.data! }))
      if (result.data.accepted && result.data.executionId) {
        toast.success(`Test trigger queued: ${result.data.executionId}`)
        trackExecution(result.data.executionId)
        setRefreshKey(value => value + 1)
      } else {
        toast.warning(`Test trigger was not accepted: ${result.data.message}`)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not send webhook test event'
      setTestErrorByEndpoint(current => ({ ...current, [endpoint.id]: message }))
      toast.error(message)
    } finally {
      setTestingEndpointId(null)
    }
  }

  const openConnection = (edge: { source: string; target: string }) => {
    if (!workflow) return
    selectWorkflow(workflow.id)
    setSelectedNode(edge.target)
    navigate('canvas')
  }

  const openCanvas = () => {
    if (!workflow) {
      toast.message('Create a workflow before opening the canvas.')
      navigate('canvas')
      return
    }
    selectWorkflow(workflow.id)
    navigate('canvas')
  }

  return (
    <section data-testid="office-workflow-bridge" className="mb-6 grid gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(300px,.75fr)]">
      <div className="relative overflow-hidden rounded-2xl border border-violet-300/15 bg-gradient-to-br from-[#17152b] via-[#171b32] to-[#101827] p-5 shadow-[0_18px_55px_rgba(5,8,25,.35)]">
        <div aria-hidden className="pointer-events-none absolute inset-0 opacity-30" style={{ backgroundImage: 'linear-gradient(rgba(167,139,250,.12) 1px,transparent 1px),linear-gradient(90deg,rgba(167,139,250,.12) 1px,transparent 1px)', backgroundSize: '32px 32px', maskImage: 'linear-gradient(to bottom right,black,transparent 85%)' }} />
        <div className="relative flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.2em] text-violet-300"><Workflow className="h-3.5 w-3.5" /> Workflow control link</div>
            <h3 className="text-base font-semibold text-white">Your office is connected to the workflow engine</h3>
            <p className="mt-1 max-w-xl text-xs leading-5 text-slate-400">Inspect the real workflow graph, follow node-to-node connections and manage the webhook that starts it.</p>
          </div>
          <button type="button" onClick={() => setRefreshKey(value => value + 1)} aria-label="Refresh workflow and webhook status" className="rounded-lg border border-white/10 bg-white/5 p-2 text-slate-300 hover:bg-white/10"><RefreshCw className={loading ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} /></button>
        </div>
        <div className="relative mt-5 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <div className="min-w-0">
            <label htmlFor="office-workflow-select" className="mb-1.5 block text-[10px] font-medium text-slate-400">Workflow to inspect</label>
            <select id="office-workflow-select" value={workflow?.id ?? ''} onChange={event => { const next = workflows.find(item => item.id === event.target.value); if (next) selectWorkflow(next.id); setRefreshKey(value => value + 1) }} className="w-full rounded-lg border border-white/10 bg-[#101426] px-3 py-2.5 text-xs text-white outline-none focus:border-violet-400">
              {workflows.length === 0 && <option value="">No workflows available</option>}
              {workflows.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </div>
          <button type="button" onClick={openCanvas} className="inline-flex items-center justify-center gap-2 rounded-lg bg-violet-500 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-violet-400"><GitBranch className="h-3.5 w-3.5" /> Open node canvas <ArrowUpRight className="h-3.5 w-3.5" /></button>
        </div>
        <div className="relative mt-4 grid grid-cols-3 gap-2">
          <div className="rounded-xl border border-white/10 bg-black/15 p-3"><p className="text-xl font-semibold text-white">{loading || loadError ? '—' : nodes.length}</p><p className="mt-1 text-[10px] text-slate-400">Workflow nodes</p></div>
          <div className="rounded-xl border border-white/10 bg-black/15 p-3"><p className="text-xl font-semibold text-white">{loading || loadError ? '—' : edges.length}</p><p className="mt-1 text-[10px] text-slate-400">Node connections</p></div>
          <div className="rounded-xl border border-white/10 bg-black/15 p-3"><p className="text-xl font-semibold text-white">{loading || loadError ? '—' : webhookNodes.length}</p><p className="mt-1 text-[10px] text-slate-400">Webhook trigger nodes</p></div>
        </div>
        {!loading && !loadError && edges.length > 0 && (
          <div className="relative mt-3 rounded-xl border border-violet-300/10 bg-black/15 p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-[9px] font-semibold uppercase tracking-[.16em] text-slate-500">Live workflow wiring</span>
              <span className="text-[9px] text-slate-500">Showing {Math.min(edges.length, 20)} of {edges.length} connections</span>
            </div>
            <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
              {edges.slice(0, 20).map(edge => {
                const source = nodes.find(node => node.id === edge.source)
                const target = nodes.find(node => node.id === edge.target)
                const sourceName = String(source?.data?.label || source?.data?.name || source?.type || 'Unknown node')
                const targetName = String(target?.data?.label || target?.data?.name || target?.type || 'Unknown node')
                return (
                  <button key={edge.id} type="button" onClick={() => openConnection(edge)} aria-label={`Open workflow connection from ${sourceName} to ${targetName}`} title={`Open ${sourceName} → ${targetName} in the workflow canvas`} className="flex w-full min-w-0 items-center gap-2 rounded-md text-left text-[10px] outline-none transition hover:bg-white/5 focus-visible:ring-2 focus-visible:ring-violet-400">
                    <span className="min-w-0 flex-1 truncate rounded-md border border-violet-300/15 bg-violet-300/5 px-2 py-1.5 text-violet-100">{sourceName}</span>
                    <span aria-hidden className="shrink-0 text-violet-300">→</span>
                    <span className="min-w-0 flex-1 truncate rounded-md border border-cyan-300/15 bg-cyan-300/5 px-2 py-1.5 text-cyan-100">{targetName}</span>
                    {edge.label && <span className="max-w-16 truncate text-[9px] text-slate-500">{edge.label}</span>}
                  </button>
                )
              })}
            </div>
          </div>
        )}
        <div className="relative mt-3 flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2.5 py-1"><CircleDot className="h-3 w-3 text-emerald-400" /> {workflow?.isActive ? 'Workflow published' : 'Workflow not published'}</span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2.5 py-1"><Cable className="h-3 w-3 text-violet-300" /> {loadError ? 'Connection status unavailable' : `${connectedNodes} nodes participating in connections`}</span>
          {workflow && <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1">{workflow.isValid ? 'Validation passed' : 'Needs validation'}</span>}
        </div>
      </div>

      <div className="rounded-2xl border border-cyan-300/15 bg-[#111c2a] p-5 shadow-[0_18px_55px_rgba(5,8,25,.25)]">
        <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.2em] text-cyan-300"><Webhook className="h-3.5 w-3.5" /> Incoming webhook triggers</div>
        <h3 className="mt-2 text-base font-semibold text-white">External events enter here</h3>
        <p className="mt-1 text-xs leading-5 text-slate-400">Publish a workflow, then register and activate its signed webhook endpoint. A trigger node by itself does not create a public endpoint.</p>
        <div className="mt-4 space-y-2">
          {loading ? <div className="rounded-lg border border-white/10 bg-black/10 px-3 py-3 text-[10px] text-slate-400">Checking registered webhook endpoints…</div> : loadError ? <div role="status" className="rounded-lg border border-rose-300/15 bg-rose-300/5 px-3 py-3 text-[10px] text-rose-200">Webhook and workflow status could not be loaded. Refresh to retry.</div> : linkedEndpoints.length > 0 ? linkedEndpoints.slice(0, 3).map(endpoint => {
            const provider = endpoint.signature_type || 'hmac_sha256'
            const testable = TESTABLE_WEBHOOK_PROVIDERS.has(provider)
            const testResult = testResultByEndpoint[endpoint.id]
            const execution = testResult?.executionId ? executions.find(item => item.id === testResult.executionId) : null
            const failedNode = testResult?.executionId ? (nodeExecutions[testResult.executionId] || []).find(item => item.status === 'error' || item.status === 'timeout') : null
            return <div key={endpoint.id} className="space-y-1.5">
              <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-black/15 px-3 py-2">
                <span className={endpoint.is_active ? 'h-2 w-2 shrink-0 rounded-full bg-emerald-400' : 'h-2 w-2 shrink-0 rounded-full bg-slate-500'} />
                <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-slate-200">/api/webhooks/{endpoint.path}</span>
                <span className="shrink-0 text-right text-[9px] text-slate-400">{endpoint.is_active ? 'Active' : 'Paused'}<br />{endpoint.trigger_count} events</span>
                {canManageTriggers && testable && <button type="button" disabled={!endpoint.is_active || testingEndpointId !== null} onClick={() => void sendTestEvent(endpoint)} className="inline-flex shrink-0 items-center gap-1 rounded-md border border-cyan-300/20 bg-cyan-300/10 px-2 py-1.5 text-[9px] font-semibold text-cyan-200 hover:bg-cyan-300/15 disabled:cursor-not-allowed disabled:opacity-40">{testingEndpointId === endpoint.id ? 'Sending…' : 'Test trigger'}</button>}
              </div>
              {testErrorByEndpoint[endpoint.id] && <div role="status" className="rounded-lg border border-rose-300/15 bg-rose-300/5 px-3 py-2 text-[10px] text-rose-200">Test trigger error: {testErrorByEndpoint[endpoint.id]}</div>}
              {testResult && <div role="status" className={testResult.accepted ? 'rounded-lg border border-emerald-300/15 bg-emerald-300/5 px-3 py-2 text-[10px] text-emerald-200' : 'rounded-lg border border-rose-300/15 bg-rose-300/5 px-3 py-2 text-[10px] text-rose-200'}>
                <span className="font-semibold">{testResult.accepted ? 'Test event accepted' : 'Test event rejected'}</span> · HTTP {testResult.statusCode} · {testResult.provider} / {testResult.eventType} · {testResult.message}
                {testResult.executionId && <p className="mt-1 break-all font-mono text-[9px]">Execution {testResult.executionId}</p>}
                {testResult.executionId && <p className="mt-1 text-[9px]">Execution status: <span className="font-semibold">{execution?.status || 'queued'}</span> · Delivery history: {testResult.recordedInDeliveryHistory ? 'recorded' : 'not recorded'}</p>}
                {failedNode?.error && <p role="status" className="mt-1 break-words text-[9px] text-rose-200">Node {failedNode.nodeId} error{failedNode.error.code ? ` (${failedNode.error.code})` : ''}: {failedNode.error.message}</p>}
              </div>}
            </div>
          }) : (
            <div className="rounded-lg border border-dashed border-white/15 bg-black/10 px-3 py-3 text-[10px] leading-5 text-slate-400">
              {webhookNodes.length > 0 ? 'This workflow has a webhook trigger node, but no registered endpoint is linked yet.' : 'No webhook endpoint is linked to this workflow yet.'}
            </div>
          )}
        </div>
        <div className="mt-4 flex items-center justify-between gap-3">
          <p className="text-[10px] text-slate-500">{loadError ? 'Status unavailable' : `${activeEndpoints.length} active · ${linkedEndpoints.reduce((sum, endpoint) => sum + endpoint.trigger_count, 0)} received events`}</p>
          <button type="button" onClick={() => { if (workflow) selectWorkflow(workflow.id); navigate('webhooks') }} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-cyan-300/20 bg-cyan-300/10 px-3 py-2 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-300/15">Manage triggers <ArrowUpRight className="h-3 w-3" /></button>
        </div>
      </div>
    </section>
  )
}
