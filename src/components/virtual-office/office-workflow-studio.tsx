'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow, Background, Controls, MiniMap, Handle, Position, addEdge,
  useNodesState, useEdgesState, type Node, type Edge, type Connection, type NodeProps,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { Activity, Check, Clock3, GitBranch, Play, Plus, Save, ShieldCheck, Webhook, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'

type OfficeNodeType =
  | 'manual_trigger' | 'schedule_trigger' | 'webhook_trigger' | 'event_trigger' | 'rss_trigger'
  | 'ai_agent' | 'ai_assistant' | 'classifier' | 'http_request' | 'app_action'
  | 'condition' | 'decision' | 'switch' | 'loop'
  | 'transform' | 'filter' | 'store' | 'retrieve'
  | 'approval' | 'assignment' | 'notification' | 'email' | 'output' | 'report' | 'external_api_response'
type DefinitionNode = { id: string; type: OfficeNodeType; label: string; config: Record<string, unknown>; position?: { x: number; y: number } }
type DefinitionEdge = { id: string; source: string; target: string; sourcePort?: string; targetPort?: string }
type OfficeDefinition = { nodes: DefinitionNode[]; edges: DefinitionEdge[] }
export type OfficeWorkflowSummary = {
  id: string; name: string; description: string; version: number
  status: 'draft' | 'active' | 'archived'
  definition: OfficeDefinition
  updated_at: string
}
type OfficeNotification = { id: string; title: string; message: string; severity: 'info' | 'success' | 'warning' | 'error'; run_id: string; created_at: string }
type OfficeRun = {
  id: string; status: string; trigger_type: string; error_code: string | null
  error_message: string | null; created_at: string; finished_at: string | null; attempt: number
}
type Approval = { id: string; run_id: string; node_id: string; title: string; message: string; created_at: string }
type OfficeRunStep = {
  node_id: string; node_type: string; position: number; status: string
  input: Record<string, unknown>; output: unknown
  error_code: string | null; error_message: string | null
  started_at: string; finished_at: string | null
}
type OfficeRunDetail = { run: OfficeRun; steps: OfficeRunStep[] }
type OfficeAgentRole = { id: string; name: string; roleType: string; status: string }
type OfficeCredential = { id: string; project_id: string; integration_id: string; name: string; auth_type: string; is_valid: boolean }
type OfficeProject = { id: string; name: string }
type CatalogField = { name: string; label: string; type?: string; required?: boolean }
type CatalogApp = { key: string; name: string; operations: Array<{ key: string; name: string; inputs: CatalogField[] }> }
type OfficeMember = { userId: string | null; email: string; displayName: string; role: string; status: string }

type FlowData = { label: string; officeType: OfficeNodeType; config: Record<string, unknown>; executionStatus?: string }
type FlowNode = Node<FlowData, 'officeStep'>

const PALETTE: Array<{ type: OfficeNodeType; label: string; group: string }> = [
  { type: 'manual_trigger', label: 'Manual trigger', group: 'Triggers' },
  { type: 'schedule_trigger', label: 'Schedule trigger', group: 'Triggers' },
  { type: 'webhook_trigger', label: 'Webhook trigger', group: 'Triggers' },
  { type: 'event_trigger', label: 'Event trigger', group: 'Triggers' },
  { type: 'rss_trigger', label: 'RSS feed trigger', group: 'Triggers' },
  { type: 'ai_agent', label: 'AI employee', group: 'AI' },
  { type: 'ai_assistant', label: 'AI assistant', group: 'AI' },
  { type: 'classifier', label: 'AI classifier', group: 'AI' },
  { type: 'http_request', label: 'HTTP request', group: 'HTTP' },
  { type: 'app_action', label: 'App action', group: 'Apps' },
  { type: 'condition', label: 'If / else', group: 'Logic' },
  { type: 'decision', label: 'Decision', group: 'Logic' },
  { type: 'switch', label: 'Switch / route', group: 'Logic' },
  { type: 'loop', label: 'Loop over items', group: 'Logic' },
  { type: 'transform', label: 'Transform data', group: 'Data' },
  { type: 'filter', label: 'Filter array', group: 'Data' },
  { type: 'store', label: 'Store value', group: 'Data' },
  { type: 'retrieve', label: 'Retrieve value', group: 'Data' },
  { type: 'approval', label: 'Human approval', group: 'Human' },
  { type: 'assignment', label: 'Assign task', group: 'Human' },
  { type: 'notification', label: 'Notification', group: 'Human' },
  { type: 'email', label: 'Send email', group: 'HTTP' },
  { type: 'output', label: 'Workflow output', group: 'Output' },
  { type: 'report', label: 'Generate report', group: 'Output' },
  { type: 'external_api_response', label: 'External API response', group: 'Output' },
]

const NODE_COLORS: Record<OfficeNodeType, string> = {
  manual_trigger: 'border-emerald-400/50 bg-emerald-400/10',
  schedule_trigger: 'border-emerald-400/50 bg-emerald-400/10',
  webhook_trigger: 'border-emerald-400/50 bg-emerald-400/10',
  event_trigger: 'border-emerald-400/50 bg-emerald-400/10',
  rss_trigger: 'border-emerald-400/50 bg-emerald-400/10',
  ai_agent: 'border-violet-400/60 bg-violet-400/10',
  ai_assistant: 'border-violet-400/60 bg-violet-400/10',
  classifier: 'border-fuchsia-400/60 bg-fuchsia-400/10',
  http_request: 'border-cyan-400/60 bg-cyan-400/10',
  app_action: 'border-teal-400/60 bg-teal-400/10',
  condition: 'border-amber-400/60 bg-amber-400/10',
  decision: 'border-amber-400/60 bg-amber-400/10',
  switch: 'border-amber-400/60 bg-amber-400/10',
  loop: 'border-amber-400/60 bg-amber-400/10',
  transform: 'border-sky-400/60 bg-sky-400/10',
  filter: 'border-sky-400/60 bg-sky-400/10',
  store: 'border-sky-400/60 bg-sky-400/10',
  retrieve: 'border-sky-400/60 bg-sky-400/10',
  approval: 'border-orange-400/60 bg-orange-400/10',
  assignment: 'border-orange-400/60 bg-orange-400/10',
  notification: 'border-orange-400/60 bg-orange-400/10',
  email: 'border-cyan-400/60 bg-cyan-400/10',
  output: 'border-slate-400/50 bg-slate-400/10',
  report: 'border-slate-400/50 bg-slate-400/10',
  external_api_response: 'border-slate-400/50 bg-slate-400/10',
}

function OfficeFlowNode({ data, selected }: NodeProps<FlowNode>) {
  const isBinaryBranch = data.officeType === 'condition' || data.officeType === 'decision'
  const executionTone = data.executionStatus === 'succeeded' ? 'border-emerald-400 ring-1 ring-emerald-400/30'
    : data.executionStatus === 'running' ? 'border-cyan-300 ring-2 ring-cyan-300/40 shadow-cyan-950/40'
    : data.executionStatus === 'failed' ? 'border-rose-400 ring-2 ring-rose-400/30 shadow-rose-950/40'
    : data.executionStatus === 'waiting_approval' ? 'border-amber-300 ring-2 ring-amber-300/30'
    : data.executionStatus === 'skipped' ? 'border-slate-500 opacity-60'
    : ''
  const isSwitch = data.officeType === 'switch'
  const isClassifier = data.officeType === 'classifier'
  const routes = isSwitch
    ? (Array.isArray(data.config.cases) ? data.config.cases : []).slice(0, 20).map((entry, index) => ({
      id: `case_${index + 1}`, label: entry && typeof entry === 'object' && 'label' in entry ? String(entry.label) : `Case ${index + 1}`,
    }))
    : isClassifier
      ? (Array.isArray(data.config.rules) ? data.config.rules : []).slice(0, 20).map((entry, index) => ({
        id: `case_${index + 1}`, label: entry && typeof entry === 'object' && 'label' in entry ? String(entry.label) : `Rule ${index + 1}`,
      }))
      : []
  return (
    <div className={`min-w-[190px] rounded-xl border px-3 py-2.5 shadow-xl ${NODE_COLORS[data.officeType]} ${executionTone} ${selected ? 'ring-2 ring-violet-300 shadow-violet-950/40' : ''}`}>
      <Handle type="target" position={Position.Top} id="input" title="Input" className="!h-2.5 !w-2.5 !border-2 !border-slate-950 !bg-cyan-300" />
      <div className="flex items-center justify-between gap-2"><p className="text-[9px] font-semibold uppercase tracking-[.14em] text-slate-400">{data.officeType.replaceAll('_', ' ')}</p>{data.executionStatus && <span className={`rounded px-1.5 py-0.5 text-[8px] uppercase tracking-[.1em] ${data.executionStatus === 'succeeded' ? 'bg-emerald-300/15 text-emerald-200' : data.executionStatus === 'failed' ? 'bg-rose-300/15 text-rose-200' : data.executionStatus === 'waiting_approval' ? 'bg-amber-300/15 text-amber-200' : data.executionStatus === 'running' ? 'bg-cyan-300/15 text-cyan-100' : 'bg-slate-700 text-slate-300'}`}>{data.executionStatus.replaceAll('_',' ')}</span>}</div>
      <p className="mt-1 text-xs font-semibold text-white">{data.label}</p>
      {isBinaryBranch ? (
        <div className="relative mt-3 h-6 text-[9px]">
          <span className="absolute left-[12%] top-1 text-emerald-300">True</span><span className="absolute right-[8%] top-1 text-rose-300">False</span>
          <Handle type="source" position={Position.Bottom} id="true" title="True output" style={{ left: '25%' }} className="!h-2.5 !w-2.5 !border-2 !border-slate-950 !bg-emerald-300" />
          <Handle type="source" position={Position.Bottom} id="false" title="False output" style={{ left: '75%' }} className="!h-2.5 !w-2.5 !border-2 !border-slate-950 !bg-rose-300" />
        </div>
      ) : isSwitch || isClassifier ? (
        <div className="relative mt-3 h-8">
          {routes.map((route, index) => <span key={route.id} className="absolute top-0 max-w-[70px] -translate-x-1/2 truncate text-[8px] text-amber-200" style={{ left: `${((index + 1) / (routes.length + 2)) * 100}%` }}>{route.label}</span>)}
          <span className="absolute right-0 top-0 text-[8px] text-slate-400">Default</span>
          {routes.map((route, index) => <Handle key={route.id} type="source" position={Position.Bottom} id={route.id} title={route.label} style={{ left: `${((index + 1) / (routes.length + 2)) * 100}%` }} className="!h-2.5 !w-2.5 !border-2 !border-slate-950 !bg-amber-300" />)}
          <Handle type="source" position={Position.Bottom} id="default" title="Default output" style={{ left: '94%' }} className="!h-2.5 !w-2.5 !border-2 !border-slate-950 !bg-slate-400" />
        </div>
      ) : (
        <div className="relative mt-3 h-5"><span className="text-[8px] text-violet-200">OUTPUT</span><Handle type="source" position={Position.Bottom} id="output" title="Output" className="!h-2.5 !w-2.5 !border-2 !border-slate-950 !bg-violet-300" /></div>
      )}
    </div>
  )
}

const officeNodeTypes = { officeStep: OfficeFlowNode }

function defaultConfig(type: OfficeNodeType): Record<string, unknown> {
  switch (type) {
    case 'schedule_trigger': return { cron: '0 9 * * 1-5', timezone: 'Africa/Lagos' }
    case 'event_trigger': return { eventName: 'customer.created' }
    case 'rss_trigger': return { feedUrl: 'https://example.com/feed.xml', intervalMinutes: 60 }
    case 'ai_agent': return { roleId: '', task: '{{ trigger.task }}' }
    case 'ai_assistant': return { roleId: '', task: '{{ trigger.task }}', temperature: 0.3 }
    case 'classifier': return { roleId: '', rules: [{ label: 'sales', condition: { value: '{{ trigger.intent }}', operator: 'equals', compareTo: 'sales' } }, { label: 'support', condition: { value: '{{ trigger.intent }}', operator: 'equals', compareTo: 'support' } }], defaultLabel: 'other' }
    case 'http_request': return { method: 'GET', url: 'https://api.example.com/resource', timeoutMs: 15000, retryAttempts: 3 }
    case 'app_action': return { projectId: '', credentialId: '', integration: '', operation: '', input: {} }
    case 'condition':
    case 'decision': return { value: '{{ trigger.status }}', operator: 'equals', compareTo: 'approved' }
    case 'switch': return { value: '{{ trigger.status }}', cases: [{ label: 'Approved', value: 'approved' }, { label: 'Rejected', value: 'rejected' }] }
    case 'loop': return { items: '{{ trigger.items }}', mapping: { value: '{{ loop.item }}', index: '{{ loop.index }}' } }
    case 'transform': return { mapping: { source: '{{ trigger.source }}' } }
    case 'filter': return { items: '{{ trigger.items }}', valuePath: 'status', operator: 'equals', compareTo: 'active' }
    case 'store': return { key: 'customer:{{ trigger.customerId }}', value: '{{ trigger }}' }
    case 'retrieve': return { key: 'customer:{{ trigger.customerId }}' }
    case 'approval': return { title: 'Approval required', message: 'Review this action before it continues.' }
    case 'assignment': return { assignedToUserId: '', title: 'Follow up with customer', description: '{{ trigger.summary }}' }
    case 'notification': return { message: 'Office task completed' }
    case 'email': return { provider: 'resend', projectId: '', credentialId: '', from: '', to: '{{ trigger.email }}', subject: 'Your enquiry', text: '{{ trigger.message }}' }
    case 'output': return { value: '{{ trigger }}' }
    case 'report': return { title: 'Office report', format: 'markdown', body: '## Summary\n\n{{ trigger.summary }}' }
    case 'external_api_response': return { status: 200, body: '{{ nodes.http_request }}', headers: { 'content-type': 'application/json' } }
    default: return {}
  }
}

function toFlowNodes(definition: OfficeDefinition): FlowNode[] {
  return definition.nodes.map((node, index) => ({
    id: node.id,
    type: 'officeStep',
    position: node.position || { x: 80 + (index % 3) * 280, y: 80 + Math.floor(index / 3) * 180 },
    data: { label: node.label, officeType: node.type, config: node.config || {} },
  }))
}

function toFlowEdges(definition: OfficeDefinition): Edge[] {
  return definition.edges.map(edge => ({
    id: edge.id, source: edge.source, target: edge.target,
    sourceHandle: edge.sourcePort, targetHandle: edge.targetPort,
    label: edge.sourcePort === 'true' ? 'True' : edge.sourcePort === 'false' ? 'False' : undefined,
    animated: false,
    style: { stroke: '#8b5cf6', strokeWidth: 1.5 },
  }))
}

export function OfficeWorkflowStudio({
  workflow: initialWorkflow,
  canManage,
  onUpdated,
  onClose,
  onOpenDualView,
}: {
  workflow: OfficeWorkflowSummary
  canManage: boolean
  onUpdated: (workflow: OfficeWorkflowSummary) => void
  onClose: () => void
  onOpenDualView?: (workflowId: string) => void
}) {
  const [workflow, setWorkflow] = useState(initialWorkflow)
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(toFlowNodes(initialWorkflow.definition))
  const [edges, setEdges, onEdgesChange] = useEdgesState(toFlowEdges(initialWorkflow.definition))
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [configText, setConfigText] = useState('{}')
  const [configError, setConfigError] = useState<string | null>(null)
  const [nodeType, setNodeType] = useState<OfficeNodeType>('http_request')
  const [busy, setBusy] = useState<'save' | 'publish' | 'run' | 'webhook' | 'template' | null>(null)
  const [templateShareToken, setTemplateShareToken] = useState<string | null>(null)
  const [templates, setTemplates] = useState<Array<{ id: string; name: string; description: string; shareToken: string; roleCount: number }>>([])
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [installToken, setInstallToken] = useState('')
  const [runPayload, setRunPayload] = useState('{}')
  const [runs, setRuns] = useState<OfficeRun[]>([])
  const [officeNotifications, setOfficeNotifications] = useState<OfficeNotification[]>([])
  const [officeNotificationsError, setOfficeNotificationsError] = useState<string | null>(null)
  const [runsError, setRunsError] = useState<string | null>(null)
  const [approvals, setApprovals] = useState<Approval[]>([])
  const [feedbackApprovalId, setFeedbackApprovalId] = useState<string | null>(null)
  const [feedbackText, setFeedbackText] = useState('')
  const [webhookName, setWebhookName] = useState('Office webhook')
  const [webhookNodeId, setWebhookNodeId] = useState(initialWorkflow.definition.nodes.find(node => node.type === 'webhook_trigger')?.id || '')
  const manualTriggerNodes = useMemo(() => nodes.filter(node => node.data.officeType === 'manual_trigger'), [nodes])
  const webhookTriggerNodes = useMemo(() => nodes.filter(node => node.data.officeType === 'webhook_trigger'), [nodes])
  const eventTriggerNodes = useMemo(() => nodes.filter(node => node.data.officeType === 'event_trigger'), [nodes])
  const [manualNodeId, setManualNodeId] = useState(initialWorkflow.definition.nodes.find(node => node.type === 'manual_trigger')?.id || '')
  const [webhooks, setWebhooks] = useState<Array<{ id: string; name: string; node_id: string | null; is_active: boolean; trigger_count: number; last_triggered_at: string | null }>>([])
  const [webhookUpdatingId, setWebhookUpdatingId] = useState<string | null>(null)
  const [newWebhookPath, setNewWebhookPath] = useState<string | null>(null)
  const [officeCredentials, setOfficeCredentials] = useState<OfficeCredential[]>([])
  const [appCatalog, setAppCatalog] = useState<CatalogApp[]>([])
  const [appCatalogError, setAppCatalogError] = useState<string | null>(null)
  const [officeCredentialsError, setOfficeCredentialsError] = useState<string | null>(null)
  const [officeProjects, setOfficeProjects] = useState<OfficeProject[]>([])
  const [officeProjectsError, setOfficeProjectsError] = useState<string | null>(null)
  const [officeMembers, setOfficeMembers] = useState<OfficeMember[]>([])
  const [officeMembersError, setOfficeMembersError] = useState<string | null>(null)
  const [agentRoles, setAgentRoles] = useState<OfficeAgentRole[]>([])
  const [agentRolesError, setAgentRolesError] = useState<string | null>(null)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [retryingRunId, setRetryingRunId] = useState<string | null>(null)
  const [cancellingRunId, setCancellingRunId] = useState<string | null>(null)
  const [runDetail, setRunDetail] = useState<OfficeRunDetail | null>(null)
  const [runDetailError, setRunDetailError] = useState<string | null>(null)
  const runDetailGeneration = useRef(0)
  const [eventNodeId, setEventNodeId] = useState(initialWorkflow.definition.nodes.find(node => node.type === 'event_trigger')?.id || '')
  const [eventPayload, setEventPayload] = useState('{}')
  const [eventBusy, setEventBusy] = useState(false)

  useEffect(() => {
    setWorkflow(initialWorkflow)
    setNodes(toFlowNodes(initialWorkflow.definition))
    setEdges(toFlowEdges(initialWorkflow.definition))
    setSelectedNodeId(null)
  }, [initialWorkflow.id, initialWorkflow.version, setNodes, setEdges])

  useEffect(() => {
    if (!manualTriggerNodes.some(node => node.id === manualNodeId)) {
      setManualNodeId(manualTriggerNodes[0]?.id || '')
    }
  }, [manualTriggerNodes, manualNodeId])

  useEffect(() => {
    if (!webhookTriggerNodes.some(node => node.id === webhookNodeId)) {
      setWebhookNodeId(webhookTriggerNodes[0]?.id || '')
    }
  }, [webhookTriggerNodes, webhookNodeId])

  useEffect(() => {
    if (!eventTriggerNodes.some(node => node.id === eventNodeId)) {
      setEventNodeId(eventTriggerNodes[0]?.id || '')
    }
  }, [eventTriggerNodes, eventNodeId])

  const selectedNode = useMemo(() => nodes.find(node => node.id === selectedNodeId) ?? null, [nodes, selectedNodeId])
  const executionNodes = useMemo(() => {
    const statusByNode = new Map((runDetail?.steps || []).map(step => [step.node_id, step.status]))
    return nodes.map(node => ({
      ...node,
      data: { ...node.data, executionStatus: statusByNode.get(node.id) },
    }))
  }, [nodes, runDetail])

  useEffect(() => {
    if (!selectedNode) { setConfigText('{}'); setConfigError(null); return }
    setConfigText(JSON.stringify(selectedNode.data.config, null, 2))
    setConfigError(null)
  }, [selectedNode?.id])

  const refreshRuns = useCallback(async () => {
    try {
      const result = await api.get<{ items: OfficeRun[] }>(`/api/v1/virtual-office/runs?workflowId=${encodeURIComponent(workflow.id)}&limit=20`)
      if (!result.success || !result.data) throw new Error(result.success ? 'No office run history returned' : result.error)
      setRuns(result.data.items)
      setRunsError(null)
    } catch (error) {
      setRunsError(error instanceof Error ? error.message : 'Could not load office run history')
    }
  }, [workflow.id])

  const refreshOfficeNotifications = useCallback(async () => {
    if (!canManage) return
    try {
      const result = await api.get<{ items: OfficeNotification[] }>(`/api/v1/virtual-office/notifications?workflowId=${encodeURIComponent(workflow.id)}&limit=20`)
      if (!result.success || !result.data) throw new Error(result.success ? 'No office notifications returned' : result.error)
      setOfficeNotifications(result.data.items)
      setOfficeNotificationsError(null)
    } catch (error) {
      setOfficeNotificationsError(error instanceof Error ? error.message : 'Could not load office notifications')
    }
  }, [canManage, workflow.id])

  const refreshWebhooks = useCallback(async () => {
    try {
      const result = await api.get<{ items: Array<{ id: string; name: string; node_id: string | null; is_active: boolean; trigger_count: number; last_triggered_at: string | null }> }>(`/api/v1/virtual-office/workflows/${encodeURIComponent(workflow.id)}/webhooks`)
      if (result.success && result.data) setWebhooks(result.data.items)
    } catch { /* the endpoint status is separately shown as unavailable by the run panel */ }
  }, [workflow.id])

  const setWebhookActive = async (webhookId: string, isActive: boolean) => {
    if (webhookUpdatingId) return
    setWebhookUpdatingId(webhookId)
    try {
      const result = await api.patch<{ id: string; is_active: boolean }>(
        `/api/v1/virtual-office/workflows/${encodeURIComponent(workflow.id)}/webhooks/${encodeURIComponent(webhookId)}`,
        { isActive },
      )
      if (!result.success || !result.data) throw new Error(result.success ? 'No webhook state returned' : result.error)
      setWebhooks(current => current.map(webhook => webhook.id === webhookId ? { ...webhook, is_active: result.data!.is_active } : webhook))
      toast.success(isActive ? 'Office webhook resumed' : 'Office webhook paused')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update office webhook')
    } finally { setWebhookUpdatingId(null) }
  }

  const refreshApprovals = useCallback(async () => {
    if (!canManage) {
      setApprovals([])
      return
    }
    try {
      const result = await api.get<{ items: Approval[] }>(`/api/v1/virtual-office/workflows/${encodeURIComponent(workflow.id)}/approvals`)
      if (!result.success || !result.data) throw new Error(result.success ? 'No office approvals returned' : result.error)
      setApprovals(result.data.items)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not load office approvals')
    }
  }, [canManage, workflow.id])

  useEffect(() => {
    let active = true
    void api.get<{ data: OfficeProject[] }>('/api/v1/projects?pageSize=100').then(result => {
      if (!active) return
      if (!result.success || !result.data) throw new Error(result.success ? 'No projects returned' : result.error)
      setOfficeProjects(result.data.data || [])
      setOfficeProjectsError(null)
    }).catch(error => {
      if (active) setOfficeProjectsError(error instanceof Error ? error.message : 'Could not load projects')
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    let active = true
    void api.get<CatalogApp[]>('/api/v1/integrations').then(result => {
      if (!active) return
      if (!result.success || !result.data) throw new Error(result.success ? 'No app catalog returned' : result.error)
      setAppCatalog(result.data.map(app => ({ key: app.key, name: app.name, operations: (app.operations || []).map(op => ({ key: op.key, name: op.name, inputs: Array.isArray(op.inputs) ? op.inputs : [] })) })))
      setAppCatalogError(null)
    }).catch(error => {
      if (active) setAppCatalogError(error instanceof Error ? error.message : 'Could not load the app catalog')
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    let active = true
    void api.get<{ data: OfficeMember[] }>('/api/v1/organizations/members?pageSize=100').then(result => {
      if (!active) return
      if (!result.success || !result.data) throw new Error(result.success ? 'No organization members returned' : result.error)
      setOfficeMembers((result.data.data || []).filter(member => member.userId && member.status === 'active'))
      setOfficeMembersError(null)
    }).catch(error => {
      if (active) setOfficeMembersError(error instanceof Error ? error.message : 'Could not load organization members')
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    let active = true
    void api.get<{ data: OfficeCredential[] }>('/api/v1/credentials?pageSize=100').then(result => {
      if (!active) return
      if (!result.success || !result.data) throw new Error(result.success ? 'No saved credentials returned' : result.error)
      setOfficeCredentials((result.data.data || []).filter(credential => credential.is_valid))
      setOfficeCredentialsError(null)
    }).catch(error => {
      if (active) setOfficeCredentialsError(error instanceof Error ? error.message : 'Could not load saved credentials')
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    let active = true
    void api.get<OfficeAgentRole[]>('/api/v1/office-agent-roles').then(result => {
      if (!active) return
      if (!result.success || !result.data) throw new Error(result.success ? 'No Office Agent roles returned' : result.error)
      setAgentRoles(result.data.filter(role => role.status === 'active'))
      setAgentRolesError(null)
    }).catch(error => {
      if (active) setAgentRolesError(error instanceof Error ? error.message : 'Could not load Office Agent roles')
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    void refreshRuns()
    void refreshWebhooks()
    void refreshOfficeNotifications()
    const timer = window.setInterval(() => {
      void refreshRuns()
      void refreshWebhooks()
      void refreshOfficeNotifications()
    }, 5000)
    return () => window.clearInterval(timer)
  }, [refreshRuns, refreshWebhooks, refreshOfficeNotifications])

  useEffect(() => { void refreshApprovals() }, [refreshApprovals])

  const inspectRun = useCallback(async (runId: string) => {
    const generation = ++runDetailGeneration.current
    setSelectedRunId(runId)
    setRunDetail(null)
    setRunDetailError(null)
    try {
      const result = await api.get<OfficeRunDetail>(`/api/v1/virtual-office/runs/${encodeURIComponent(runId)}`)
      if (generation !== runDetailGeneration.current) return
      if (!result.success || !result.data) throw new Error(result.success ? 'No office run detail returned' : result.error)
      setRunDetail(result.data)
    } catch (error) {
      if (generation === runDetailGeneration.current) setRunDetailError(error instanceof Error ? error.message : 'Could not load office run detail')
    }
  }, [])

  useEffect(() => {
    if (!selectedRunId) return
    void inspectRun(selectedRunId)
    const timer = window.setInterval(() => void inspectRun(selectedRunId), 5000)
    return () => {
      window.clearInterval(timer)
      runDetailGeneration.current += 1
    }
  }, [selectedRunId, inspectRun])

  const cancelOfficeRun = async (runId: string) => {
    if (cancellingRunId) return
    setCancellingRunId(runId)
    try {
      const result = await api.post<{ runId: string; status: string }>(
        `/api/v1/virtual-office/runs/${encodeURIComponent(runId)}/cancel`, {},
      )
      if (!result.success || !result.data) throw new Error(result.success ? 'Cancellation was not confirmed' : result.error)
      toast.success('Office run cancelled', { description: result.data.runId })
      await refreshRuns()
      await inspectRun(runId)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not cancel office run')
    } finally { setCancellingRunId(null) }
  }

  const retryOfficeRun = async (runId: string) => {
    if (retryingRunId) return
    setRetryingRunId(runId)
    try {
      const result = await api.post<{ runId: string; status: string }>(
        `/api/v1/virtual-office/runs/${encodeURIComponent(runId)}/retry`, {},
      )
      if (!result.success || !result.data) throw new Error(result.success ? 'Retry was not queued' : result.error)
      toast.success('Office run retry queued', { description: result.data.runId })
      await refreshRuns()
      await inspectRun(runId)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not retry office run')
    } finally { setRetryingRunId(null) }
  }

  const dispatchEvent = async () => {
    if (eventBusy || workflow.status !== 'active') return
    const eventNode = eventTriggerNodes.find(node => node.id === eventNodeId)
    const eventName = eventNode && typeof eventNode.data.config.eventName === 'string' ? eventNode.data.config.eventName.trim() : ''
    if (!eventNode || !eventName) {
      toast.error('Select an Event Trigger node with a configured eventName first')
      return
    }
    let payload: unknown
    try {
      payload = JSON.parse(eventPayload)
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Event payload must be a JSON object')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Invalid event payload')
      return
    }
    setEventBusy(true)
    try {
      const result = await api.post<{ runId: string; status: string }>('/api/v1/virtual-office/events', {
        workflowId: workflow.id, eventNodeId: eventNode.id, eventName, payload,
      }, { headers: { 'Idempotency-Key': `event-${crypto.randomUUID()}` } })
      if (!result.success || !result.data) throw new Error(result.success ? 'Office event was not queued' : result.error)
      toast.success('Office event queued', { description: result.data.runId })
      void refreshRuns()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not dispatch office event')
    } finally { setEventBusy(false) }
  }

  const onConnect = useCallback((connection: Connection) => {
    if (!connection.source || !connection.target || connection.source === connection.target) return
    setEdges(current => addEdge({
      ...connection,
      id: `ofe-${crypto.randomUUID()}`,
      style: { stroke: '#8b5cf6', strokeWidth: 1.5 },
      animated: false,
    }, current))
  }, [setEdges])

  const addNode = () => {
    const selected = PALETTE.find(item => item.type === nodeType)
    if (!selected) return
    const id = `ofn-${crypto.randomUUID()}`
    setNodes(current => [...current, {
      id, type: 'officeStep',
      position: { x: 120 + (current.length % 3) * 260, y: 120 + Math.floor(current.length / 3) * 180 },
      data: { label: selected.label, officeType: selected.type, config: defaultConfig(selected.type) },
    }])
    setSelectedNodeId(id)
  }

  const updateSelectedConfig = (patch: Record<string, unknown>) => {
    if (!selectedNode) return
    const nextConfig = { ...selectedNode.data.config, ...patch }
    setNodes(current => current.map(node => node.id === selectedNode.id ? { ...node, data: { ...node.data, config: nextConfig } } : node))
    setConfigText(JSON.stringify(nextConfig, null, 2))
    setConfigError(null)
  }

  const applyConfig = () => {
    if (!selectedNode) return
    try {
      const config = JSON.parse(configText)
      if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Configuration must be a JSON object')
      setNodes(current => current.map(node => node.id === selectedNode.id ? { ...node, data: { ...node.data, config } } : node))
      setConfigError(null)
      toast.success('Node configuration applied')
    } catch (error) {
      setConfigError(error instanceof Error ? error.message : 'Invalid JSON configuration')
    }
  }

  const buildDefinition = (): OfficeDefinition => ({
    nodes: nodes.map(node => ({
      id: node.id,
      type: node.data.officeType,
      label: node.data.label,
      config: node.data.config,
      position: { x: node.position.x, y: node.position.y },
    })),
    edges: edges.map(edge => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      ...(edge.sourceHandle ? { sourcePort: edge.sourceHandle } : {}),
      ...(edge.targetHandle ? { targetPort: edge.targetHandle } : {}),
    })),
  })

  const saveChanges = async (): Promise<OfficeWorkflowSummary | null> => {
    if (busy) return null
    setBusy('save')
    try {
      const result = await api.patch<OfficeWorkflowSummary>(`/api/v1/virtual-office/workflows/${encodeURIComponent(workflow.id)}`, {
        expectedVersion: workflow.version,
        name: workflow.name,
        description: workflow.description,
        definition: buildDefinition(),
      })
      if (!result.success || !result.data) throw new Error(result.success ? 'Office workflow save returned no record' : result.error)
      setWorkflow(result.data)
      onUpdated(result.data)
      toast.success('Office workflow saved')
      return result.data
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save office workflow')
      return null
    } finally { setBusy(null) }
  }

  const publishWorkflow = async () => {
    const saved = await saveChanges()
    if (!saved) return
    setBusy('publish')
    try {
      const result = await api.post<OfficeWorkflowSummary>(`/api/v1/virtual-office/workflows/${encodeURIComponent(workflow.id)}/publish`, { expectedVersion: saved.version })
      if (!result.success || !result.data) throw new Error(result.success ? 'Publish returned no workflow' : result.error)
      const next = { ...saved, ...result.data, status: 'active' as const }
      setWorkflow(next)
      onUpdated(next)
      toast.success('Office workflow published')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not publish office workflow')
    } finally { setBusy(null) }
  }

  const runWorkflow = async () => {
    if (busy) return
    const manualNode = manualTriggerNodes.find(node => node.id === manualNodeId)
    if (!manualNode) {
      toast.error('Select a Manual Trigger node before starting this workflow')
      return
    }
    let triggerData: unknown
    try {
      triggerData = JSON.parse(runPayload)
      if (!triggerData || typeof triggerData !== 'object' || Array.isArray(triggerData)) throw new Error('Trigger payload must be a JSON object')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Invalid trigger payload')
      return
    }
    setBusy('run')
    try {
      const result = await api.post<{ runId: string; status: string }>(
        `/api/v1/virtual-office/workflows/${encodeURIComponent(workflow.id)}/run`,
        { triggerNodeId: manualNode.id, triggerData },
        { headers: { 'Idempotency-Key': `manual-${crypto.randomUUID()}` } },
      )
      if (!result.success || !result.data) throw new Error(result.success ? 'Office run was not queued' : result.error)
      toast.success('Office run queued', { description: result.data.runId })
      void refreshRuns()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not start office run')
    } finally { setBusy(null) }
  }

  const createWebhook = async () => {
    if (busy || workflow.status !== 'active') return
    if (!webhookNodeId) { toast.error('Add and save a Webhook Trigger node before creating an endpoint'); return }
    setBusy('webhook')
    try {
      const result = await api.post<{ ingressPath: string; token: string }>(
        `/api/v1/virtual-office/workflows/${encodeURIComponent(workflow.id)}/webhooks`,
        { name: webhookName, nodeId: webhookNodeId },
      )
      if (!result.success || !result.data) throw new Error(result.success ? 'Webhook was not created' : result.error)
      setNewWebhookPath(result.data.ingressPath)
      toast.success('Office webhook created. Copy its URL now; the secret is only displayed once.')
      void refreshWebhooks()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not create office webhook')
    } finally { setBusy(null) }
  }

  const resolveApproval = async (approvalId: string, decision: 'approved' | 'rejected' | 'sent_back', feedback?: string) => {
    try {
      const result = await api.post(`/api/v1/virtual-office/approvals/${encodeURIComponent(approvalId)}`, { decision, ...(decision === 'sent_back' ? { feedback } : {}) })
      if (!result.success) throw new Error(result.error)
      toast.success(decision === 'approved' ? 'Office approval granted' : decision === 'sent_back' ? 'Sent back with feedback — the AI employee will revise' : 'Office approval rejected')
      setFeedbackApprovalId(null)
      void refreshApprovals()
      void refreshRuns()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not resolve office approval')
    }
  }

  const saveAsTemplate = async () => {
    setBusy('template')
    try {
      const result = await api.post<{ templateId: string; name: string; shareToken: string; roleCount: number }>(`/api/v1/virtual-office/workflows/${encodeURIComponent(workflow.id)}/export-template`, {})
      if (!result.success || !result.data) throw new Error(result.success ? 'Template save returned no data' : result.error)
      setTemplateShareToken(result.data.shareToken)
      toast.success(`Saved "${result.data.name}" as a reusable office template`)
      void loadTemplates()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save the office template')
    } finally {
      setBusy(null)
    }
  }

  const loadTemplates = useCallback(async () => {
    try {
      const result = await api.get<{ templates: Array<{ id: string; name: string; description: string; shareToken: string; roleCount: number }> }>('/api/v1/virtual-office/templates')
      if (result.success && result.data) setTemplates(result.data.templates || [])
    } catch { /* best-effort listing */ }
  }, [])

  const installTemplate = async (shareToken: string) => {
    setBusy('template')
    try {
      const result = await api.post<{ workflowId: string; name: string }>('/api/v1/virtual-office/templates/install', { shareToken: shareToken.trim().toLowerCase() })
      if (!result.success || !result.data) throw new Error(result.success ? 'Install returned no data' : result.error)
      toast.success(`Installed "${result.data.name}" as a new draft workflow`)
      setInstallToken('')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not install the office template')
    } finally {
      setBusy(null)
    }
  }

  const copyShareLink = async (shareToken: string) => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/app?virtual-office&template=${shareToken}`)
      toast.success('Template share link copied')
    } catch {
      toast.error('Could not copy the link — copy the code manually: ' + shareToken)
    }
  }

  return (
    <section data-testid="office-workflow-studio" className="mt-5 overflow-hidden rounded-2xl border border-violet-300/20 bg-[#0e1626]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-slate-900/80 px-4 py-3">
        <div className="min-w-0">
          <p className="text-[9px] font-semibold uppercase tracking-[.18em] text-cyan-300">Office Node Studio</p>
          <h3 className="truncate text-sm font-semibold text-white">{workflow.name}</h3>
          <p className="mt-0.5 text-[10px] text-slate-500">Version {workflow.version} · {nodes.length} nodes · {edges.length} connections</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {onOpenDualView && <button type="button" onClick={() => onOpenDualView(workflow.id)} className="inline-flex items-center gap-1.5 rounded-lg border border-violet-300/20 bg-violet-300/10 px-3 py-2 text-[10px] font-semibold text-violet-100">View in Office</button>}
          <button type="button" onClick={() => void saveChanges()} disabled={!canManage || busy !== null} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-2 text-[10px] text-slate-200 disabled:opacity-50"><Save className="h-3.5 w-3.5"/>{busy === 'save' ? 'Saving…' : 'Save'}</button>
          <button type="button" onClick={() => void publishWorkflow()} disabled={!canManage || busy !== null} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600/90 px-3 py-2 text-[10px] font-semibold text-white disabled:opacity-50"><Check className="h-3.5 w-3.5"/>{busy === 'publish' ? 'Publishing…' : workflow.status === 'active' ? 'Republish' : 'Publish'}</button>
          <button type="button" onClick={() => void runWorkflow()} disabled={!canManage || busy !== null || !nodes.some(node => node.data.officeType === 'manual_trigger')} title={!nodes.some(node => node.data.officeType === 'manual_trigger') ? 'Add a Manual Trigger node before running this workflow' : undefined} className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-2 text-[10px] font-semibold text-white disabled:opacity-50"><Play className="h-3.5 w-3.5"/>{busy === 'run' ? 'Queueing…' : 'Run now'}</button>
          <button type="button" onClick={() => void saveAsTemplate()} disabled={!canManage || busy !== null} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-2 text-[10px] text-slate-200 disabled:opacity-50">{busy === 'template' ? 'Saving…' : 'Save as Template'}</button>
          <button type="button" onClick={onClose} aria-label="Close Office Node Studio" className="rounded-lg border border-white/10 p-2 text-slate-400 hover:text-white"><X className="h-3.5 w-3.5"/></button>
        </div>
      </div>

      <div className="border-t border-white/10 bg-slate-950/60 px-4 py-2">
        <button type="button" onClick={() => { setTemplatesOpen(current => !current); if (!templatesOpen) void loadTemplates() }} aria-expanded={templatesOpen} className="flex w-full items-center justify-between text-[10px] font-semibold text-slate-300">
          <span>Office Templates {templates.length > 0 ? `(${templates.length})` : ''}</span>
          <span className="text-[9px] text-slate-500">{templatesOpen ? 'Hide' : 'Clone a proven office or share yours'}</span>
        </button>
        {templatesOpen && <div className="mt-2 space-y-2">
          {templateShareToken && <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-300/20 bg-emerald-300/5 p-2">
            <span className="text-[9px] text-emerald-200">Saved. Share code:</span>
            <code className="rounded bg-black/40 px-2 py-1 font-mono text-[9px] text-emerald-100">{templateShareToken}</code>
            <button type="button" onClick={() => void copyShareLink(templateShareToken)} className="rounded-md border border-emerald-300/30 px-2 py-1 text-[9px] text-emerald-200">Copy share link</button>
          </div>}
          {templates.length === 0 ? <p className="text-[9px] text-slate-500">No office templates yet. Build a multi-agent office flow and press Save as Template to make it clonable.</p> :
            <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">{templates.map(template => <div key={template.id} className="rounded-lg border border-white/10 bg-black/20 p-2">
              <p className="text-[10px] font-semibold text-white">{template.name}</p>
              <p className="mt-0.5 text-[9px] text-slate-500">{template.description || 'No description'} · {template.roleCount} AI employees</p>
              <div className="mt-1.5 flex gap-1.5">
                <button type="button" onClick={() => void installTemplate(template.shareToken)} disabled={!canManage || busy !== null} className="rounded-md border border-violet-300/30 px-2 py-1 text-[9px] font-semibold text-violet-200 disabled:opacity-50">Clone to new workflow</button>
                <button type="button" onClick={() => void copyShareLink(template.shareToken)} className="rounded-md border border-white/10 px-2 py-1 text-[9px] text-slate-400">Share</button>
              </div>
            </div>)}</div>}
          <div className="flex items-center gap-2">
            <input value={installToken} onChange={event => setInstallToken(event.target.value)} maxLength={32} placeholder="Paste a 32-character template share code" className="min-w-0 flex-1 rounded-lg border border-white/10 bg-slate-900 px-2.5 py-2 text-[10px] text-white" aria-label="Template share code"/>
            <button type="button" onClick={() => installToken.trim().length === 32 && void installTemplate(installToken.trim())} disabled={!canManage || busy !== null || installToken.trim().length !== 32} className="rounded-md border border-violet-300/20 bg-violet-300/10 px-2.5 py-2 text-[9px] font-semibold text-violet-100 disabled:opacity-50">Install</button>
          </div>
        </div>}
      </div>
      <div className="grid min-h-[620px] xl:grid-cols-[minmax(0,1fr)_310px]">
        <div className="flex min-h-[620px] flex-col border-b border-white/10 xl:border-b-0 xl:border-r">
          <div className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-slate-950/60 px-3 py-2">
            <select value={nodeType} disabled={!canManage} onChange={event => setNodeType(event.target.value as OfficeNodeType)} aria-label="Node type to add" className="min-w-[180px] rounded-lg border border-white/10 bg-slate-900 px-2.5 py-2 text-[10px] text-slate-200">
              {['Triggers','AI','HTTP','Apps','Logic','Data','Human','Output'].map(group => <optgroup key={group} label={group}>{PALETTE.filter(item => item.group === group).map(item => <option key={item.type} value={item.type}>{item.label}</option>)}</optgroup>)}
            </select>
            <button type="button" onClick={addNode} disabled={!canManage} className="inline-flex items-center gap-1.5 rounded-lg border border-violet-300/20 bg-violet-300/10 px-3 py-2 text-[10px] font-semibold text-violet-100"><Plus className="h-3 w-3"/>Add node</button>
            <span className="ml-auto text-[9px] text-slate-500">Drag nodes · connect output ports to input ports · select a node to configure it</span>
          </div>
          <div className="min-h-[520px] flex-1" data-testid="office-flow-editor">
            <ReactFlow nodes={executionNodes} edges={edges} nodeTypes={officeNodeTypes} nodesDraggable={canManage} nodesConnectable={canManage} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={canManage ? onConnect : undefined} onNodeClick={(_event, node) => setSelectedNodeId(node.id)} fitView fitViewOptions={{ padding: 0.25 }} deleteKeyCode={canManage ? ['Backspace','Delete'] : []} proOptions={{ hideAttribution: true }}>
              <Background color="#29344b" gap={24} size={1}/>
              <MiniMap pannable zoomable nodeColor={node => NODE_COLORS[(node.data as FlowData).officeType]?.includes('emerald') ? '#10b981' : '#8b5cf6'} maskColor="rgba(3,7,18,.65)"/>
              <Controls/>
            </ReactFlow>
          </div>
        </div>

        <aside className="min-h-[620px] space-y-4 overflow-y-auto p-4">
          <div>
            <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.14em] text-violet-200"><GitBranch className="h-3.5 w-3.5"/>Node configuration</div>
            {selectedNode ? (
              <div className="space-y-2 rounded-xl border border-white/10 bg-slate-950/70 p-3">
                <label className="block text-[9px] text-slate-400">Node label</label>
                <input value={selectedNode.data.label} readOnly={!canManage} onChange={event => setNodes(current => current.map(node => node.id === selectedNode.id ? { ...node, data: { ...node.data, label: event.target.value } } : node))} maxLength={120} className="w-full rounded-lg border border-white/10 bg-slate-900 px-2.5 py-2 text-xs text-white"/>
                <p className="text-[9px] text-slate-500">{selectedNode.data.officeType.replaceAll('_',' ')} · {selectedNode.id}</p>
                {selectedNode.data.officeType === 'http_request' && <div className="space-y-1">
                  <label htmlFor="office-http-credential" className="block pt-1 text-[9px] text-slate-400">Saved API credential</label>
                  <select id="office-http-credential" disabled={!canManage} value={typeof selectedNode.data.config.credentialId === 'string' ? selectedNode.data.config.credentialId : ''} onChange={event => {
                    const credential = officeCredentials.find(item => item.id === event.target.value)
                    const nextConfig = {
                      ...selectedNode.data.config,
                      credentialId: credential?.id || '',
                      projectId: credential?.project_id || '',
                    }
                    setNodes(current => current.map(node => node.id === selectedNode.id ? { ...node, data: { ...node.data, config: nextConfig } } : node))
                    setConfigText(JSON.stringify(nextConfig, null, 2))
                  }} className="w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">
                    <option value="">No saved credential (public endpoint)</option>
                    {officeCredentials.map(credential => <option key={credential.id} value={credential.id}>{credential.name} · {credential.integration_id} · {credential.auth_type}</option>)}
                  </select>
                  {officeCredentialsError && <p role="status" className="text-[9px] text-rose-300">{officeCredentialsError}</p>}
                  <p className="text-[9px] text-slate-500">Credential secrets are resolved by the worker from the encrypted vault and are never stored in this workflow.</p>
                </div>}
                {['ai_agent', 'ai_assistant', 'classifier'].includes(selectedNode.data.officeType) && <div className="space-y-2 rounded-lg border border-violet-300/10 bg-violet-300/[.03] p-2">
                  <label htmlFor="office-agent-role" className="block pt-1 text-[9px] text-slate-400">Office Agent role</label>
                  <select id="office-agent-role" disabled={!canManage} value={typeof selectedNode.data.config.roleId === 'string' ? selectedNode.data.config.roleId : ''} onChange={event => {
                    const nextConfig = { ...selectedNode.data.config, roleId: event.target.value }
                    setNodes(current => current.map(node => node.id === selectedNode.id ? { ...node, data: { ...node.data, config: nextConfig } } : node))
                    setConfigText(JSON.stringify(nextConfig, null, 2))
                  }} className="w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">
                    <option value="">Choose an active Office Agent</option>
                    {agentRoles.map(role => <option key={role.id} value={role.id}>{role.name} · {role.roleType.replaceAll('_',' ')}</option>)}
                  </select>
                  {agentRolesError && <p role="status" className="text-[9px] text-rose-300">{agentRolesError}</p>}
                  <label htmlFor="office-agent-project" className="block pt-2 text-[9px] text-slate-400">Project and connected tools</label>
                  <select id="office-agent-project" disabled={!canManage} value={typeof selectedNode.data.config.projectId === 'string' ? selectedNode.data.config.projectId : ''} onChange={event => {
                    const nextConfig = { ...selectedNode.data.config, projectId: event.target.value, credentialIds: [] }
                    setNodes(current => current.map(node => node.id === selectedNode.id ? { ...node, data: { ...node.data, config: nextConfig } } : node))
                    setConfigText(JSON.stringify(nextConfig, null, 2))
                  }} className="w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">
                    <option value="">AI-only (no integration tools)</option>
                    {officeProjects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                  </select>
                  {officeProjectsError && <p role="status" className="text-[9px] text-rose-300">{officeProjectsError}</p>}
                  {typeof selectedNode.data.config.projectId === 'string' && selectedNode.data.config.projectId && <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-white/5 bg-slate-950/60 p-2">
                    <p className="mb-1 text-[9px] text-slate-400">Select 1–10 credentials for this AI Employee</p>
                    {officeCredentials.filter(credential => credential.project_id === selectedNode.data.config.projectId).map(credential => {
                      const selectedIds = Array.isArray(selectedNode.data.config.credentialIds) ? selectedNode.data.config.credentialIds.filter((id): id is string => typeof id === 'string') : []
                      return <label key={credential.id} className="flex items-center gap-2 py-1 text-[9px] text-slate-300">
                        <input type="checkbox" disabled={!canManage} checked={selectedIds.includes(credential.id)} onChange={event => {
                          const nextIds = event.target.checked ? [...selectedIds, credential.id] : selectedIds.filter(id => id !== credential.id)
                          if (nextIds.length > 10) { toast.error('An AI Employee can use at most 10 saved credentials'); return }
                          const nextConfig = { ...selectedNode.data.config, credentialIds: nextIds }
                          setNodes(current => current.map(node => node.id === selectedNode.id ? { ...node, data: { ...node.data, config: nextConfig } } : node))
                          setConfigText(JSON.stringify(nextConfig, null, 2))
                        }}/>
                        <span className="min-w-0 flex-1 truncate">{credential.name}</span>
                        <span className="shrink-0 text-slate-500">{credential.integration_id}</span>
                      </label>
                    })}
                    {officeCredentials.filter(credential => credential.project_id === selectedNode.data.config.projectId).length === 0 && <p className="text-[9px] text-slate-500">No valid credentials are connected to this project.</p>}
                  </div>}
                  {officeCredentialsError && <p role="status" className="text-[9px] text-rose-300">{officeCredentialsError}</p>}
                  <p className="text-[9px] text-slate-500">Tools are role-scoped: autonomous read operations only; writes are submitted as proposals for approval, never executed directly.</p>
                </div>}
                {selectedNode.data.officeType === 'app_action' && (() => {
                  const config = selectedNode.data.config
                  const app = appCatalog.find(item => item.key === config.integration)
                  const operation = app?.operations.find(item => item.key === config.operation)
                  const input = (config.input && typeof config.input === 'object' && !Array.isArray(config.input) ? config.input : {}) as Record<string, unknown>
                  const credentials = officeCredentials.filter(credential => credential.project_id === config.projectId && credential.integration_id === config.integration)
                  const setInput = (field: CatalogField, raw: string) => {
                    const next: Record<string, unknown> = { ...input }
                    if (raw === '') delete next[field.name]
                    else if (field.type === 'number' && /^-?\d+(\.\d+)?$/.test(raw)) next[field.name] = Number(raw)
                    else if (field.type === 'boolean' && (raw === 'true' || raw === 'false')) next[field.name] = raw === 'true'
                    else next[field.name] = raw
                    updateSelectedConfig({ input: next })
                  }
                  return <div className="space-y-2 rounded-lg border border-teal-300/10 bg-teal-300/[.03] p-2" data-testid="office-app-action-config">
                    <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-teal-200">App action</p>
                    <label className="block text-[9px] text-slate-400">App<select value={String(config.integration || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ integration: event.target.value, operation: '', credentialId: '', input: {} })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="">Choose an app</option>{appCatalog.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}</select></label>
                    {appCatalogError && <p role="status" className="text-[9px] text-rose-300">{appCatalogError}</p>}
                    {app && <label className="block text-[9px] text-slate-400">Operation<select value={String(config.operation || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ operation: event.target.value, input: {} })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="">Choose an operation</option>{app.operations.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}</select></label>}
                    <label className="block text-[9px] text-slate-400">Project<select value={String(config.projectId || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ projectId: event.target.value, credentialId: '' })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="">Select a project</option>{officeProjects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
                    {Boolean(config.projectId) && Boolean(config.integration) && <label className="block text-[9px] text-slate-400">Saved connection<select value={String(config.credentialId || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ credentialId: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="">Choose a saved connection</option>{credentials.map(credential => <option key={credential.id} value={credential.id}>{credential.name} · {credential.auth_type}</option>)}</select></label>}
                    {Boolean(config.projectId) && Boolean(config.integration) && credentials.length === 0 && <p className="text-[9px] text-slate-500">No valid connection for this app in the project. Add one under Integrations first.</p>}
                    {operation && operation.inputs.map(field => (
                      <label key={field.name} className="block text-[9px] text-slate-400">{field.label}{field.required ? ' *' : ''}
                        {field.type === 'boolean'
                          ? <select value={input[field.name] === undefined ? '' : String(input[field.name])} disabled={!canManage} onChange={event => setInput(field, event.target.value)} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="">Not set</option><option value="true">Yes</option><option value="false">No</option></select>
                          : <input value={input[field.name] === undefined ? '' : String(input[field.name])} disabled={!canManage} onChange={event => setInput(field, event.target.value)} placeholder="Text or {{ trigger.field }}" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/>}
                      </label>
                    ))}
                    <p className="text-[8px] text-slate-500">Runs through the same connector engine as the workflow canvas. Actions that change something outside LaylaFlow are never retried automatically, and a failed one is not replayed.</p>
                  </div>
                })()}
                {selectedNode.data.officeType === 'http_request' && <div className="space-y-2 rounded-lg border border-cyan-300/10 bg-cyan-300/[.03] p-2">
                  <label className="block text-[9px] text-slate-400">HTTP method<select value={String(selectedNode.data.config.method || 'GET')} disabled={!canManage} onChange={event => updateSelectedConfig({ method: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">{['GET','POST','PUT','PATCH','DELETE'].map(method => <option key={method} value={method}>{method}</option>)}</select></label>
                  <label className="block text-[9px] text-slate-400">Destination URL<input value={String(selectedNode.data.config.url || '')} disabled={!canManage} maxLength={2048} onChange={event => updateSelectedConfig({ url: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
                  <label className="block text-[9px] text-slate-400">Timeout (milliseconds)<input type="number" min={1000} max={30000} step={500} value={Number(selectedNode.data.config.timeoutMs || 15000)} disabled={!canManage} onChange={event => updateSelectedConfig({ timeoutMs: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
                  <label className="block text-[9px] text-slate-400">Maximum attempts (GET only)<select value={String(selectedNode.data.config.retryAttempts || 3)} disabled={!canManage} onChange={event => updateSelectedConfig({ retryAttempts: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">{[1,2,3,4].map(count => <option key={count} value={count}>{count} attempt{count === 1 ? '' : 's'}</option>)}</select></label>
                  <p className="text-[8px] text-slate-500">Retries only transient 408, 425, 429 and 5xx responses for GET. POST, PUT, PATCH and DELETE are never automatically replayed.</p>
                </div>}
                {selectedNode.data.officeType === 'email' && <div className="space-y-2 rounded-lg border border-cyan-300/10 bg-cyan-300/[.03] p-2">
                  <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-cyan-200">Email delivery</p>
                  <label className="block text-[9px] text-slate-400">Provider<select value={String(selectedNode.data.config.provider || 'resend')} disabled={!canManage} onChange={event => updateSelectedConfig({ provider: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="resend">Resend</option><option value="sendgrid">SendGrid</option><option value="postmark">Postmark</option></select></label>
                  <label className="block text-[9px] text-slate-400">Project<select value={String(selectedNode.data.config.projectId || '')} disabled={!canManage} onChange={event => { const project = officeProjects.find(item => item.id === event.target.value); updateSelectedConfig({ projectId: project?.id || '', credentialId: '' }) }} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="">Select a project</option>{officeProjects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
                  {Boolean(selectedNode.data.config.projectId) && <label className="block text-[9px] text-slate-400">Provider credential<select value={String(selectedNode.data.config.credentialId || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ credentialId: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="">Choose saved credential</option>{officeCredentials.filter(credential => credential.project_id === selectedNode.data.config.projectId).map(credential => <option key={credential.id} value={credential.id}>{credential.name} · {credential.auth_type}</option>)}</select></label>}
                  <label className="block text-[9px] text-slate-400">From address<input type="email" value={String(selectedNode.data.config.from || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ from: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
                  <label className="block text-[9px] text-slate-400">To address(es)<input value={String(selectedNode.data.config.to || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ to: event.target.value })} placeholder="customer@example.com" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
                  <label className="block text-[9px] text-slate-400">Subject<input maxLength={200} value={String(selectedNode.data.config.subject || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ subject: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
                  <label className="block text-[9px] text-slate-400">Text body<textarea rows={4} maxLength={20000} value={String(selectedNode.data.config.text || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ text: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
                  <label className="block text-[9px] text-slate-400">HTML body (optional)<textarea rows={3} maxLength={50000} value={String(selectedNode.data.config.html || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ html: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
                  <p className="text-[8px] text-slate-500">Delivery uses the selected encrypted credential. A timeout after the provider accepts the message is marked outcome-unknown and is not automatically replayed.</p>
                </div>}
                {selectedNode.data.officeType === 'assignment' && <div className="space-y-2 rounded-lg border border-orange-300/10 bg-orange-300/[.03] p-2">
                  <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-orange-200">Assign to a person</p>
                  <label className="block text-[9px] text-slate-400">Organization member<select value={String(selectedNode.data.config.assignedToUserId || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ assignedToUserId: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="">Choose an active member</option>{officeMembers.map(member => <option key={member.userId} value={member.userId || ''}>{member.displayName} · {member.role}</option>)}</select></label>
                  {officeMembersError && <p role="status" className="text-[9px] text-rose-300">{officeMembersError}</p>}
                  <label className="block text-[9px] text-slate-400">Task title<input maxLength={200} value={String(selectedNode.data.config.title || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ title: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
                  <label className="block text-[9px] text-slate-400">Task details<textarea rows={4} maxLength={8000} value={String(selectedNode.data.config.description || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ description: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
                </div>}
                {selectedNode.data.officeType === 'schedule_trigger' && <div className="space-y-2 rounded-lg border border-emerald-300/10 bg-emerald-300/[.03] p-2">
                  <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-emerald-200">Schedule</p>
                  <label className="block text-[9px] text-slate-400">Cron expression<input maxLength={120} value={String(selectedNode.data.config.cron || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ cron: event.target.value })} placeholder="0 9 * * 1-5" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
                  <label className="block text-[9px] text-slate-400">Timezone<input maxLength={80} value={String(selectedNode.data.config.timezone || 'UTC')} disabled={!canManage} onChange={event => updateSelectedConfig({ timezone: event.target.value })} placeholder="Africa/Lagos" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
                  <p className="text-[8px] text-slate-500">Schedules are synchronized when the workflow version is published.</p>
                </div>}
                {selectedNode.data.officeType === 'event_trigger' && <div className="space-y-2 rounded-lg border border-emerald-300/10 bg-emerald-300/[.03] p-2">
                  <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-emerald-200">Event subscription</p>
                  <label className="block text-[9px] text-slate-400">Event name<input maxLength={120} value={String(selectedNode.data.config.eventName || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ eventName: event.target.value })} placeholder="customer.created" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
                  <p className="text-[8px] text-slate-500">Use this exact event name when dispatching to the selected Event Trigger.</p>
                </div>}
                {selectedNode.data.officeType === 'rss_trigger' && <div className="space-y-2 rounded-lg border border-emerald-300/10 bg-emerald-300/[.03] p-2">
                  <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-emerald-200">RSS feed</p>
                  <label className="block text-[9px] text-slate-400">Feed URL (HTTPS)<input maxLength={2000} value={String(selectedNode.data.config.feedUrl || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ feedUrl: event.target.value })} placeholder="https://example.com/feed.xml" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
                  <label className="block text-[9px] text-slate-400">Poll interval<select value={String(selectedNode.data.config.intervalMinutes || 60)} disabled={!canManage} onChange={event => updateSelectedConfig({ intervalMinutes: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">{[15, 30, 60, 120, 240, 720, 1440].map(minutes => <option key={minutes} value={minutes}>{minutes >= 1440 ? 'daily' : minutes >= 60 ? `every ${minutes / 60}h` : `every ${minutes}m`}</option>)}</select></label>
                  <p className="text-[8px] text-slate-500">The office polls the feed on this interval, deduplicates items by guid/link and starts one run per new item with clean fields (title, summary, author, image, published time).</p>
                </div>}
                {['condition', 'decision'].includes(selectedNode.data.officeType) && <div className="space-y-2 rounded-lg border border-amber-300/10 bg-amber-300/[.03] p-2">
                  <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-amber-200">Boolean decision</p>
                  <label className="block text-[9px] text-slate-400">Value expression<input value={String(selectedNode.data.config.value || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ value: event.target.value })} placeholder="{{ trigger.status }}" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
                  <label className="block text-[9px] text-slate-400">Comparison<select value={String(selectedNode.data.config.operator || 'equals')} disabled={!canManage} onChange={event => updateSelectedConfig({ operator: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">{['equals','not_equals','exists','not_exists','contains','greater_than','less_than'].map(op => <option key={op} value={op}>{op.replaceAll('_',' ')}</option>)}</select></label>
                  <label className="block text-[9px] text-slate-400">Compare against<input value={String(selectedNode.data.config.compareTo ?? '')} disabled={!canManage} onChange={event => updateSelectedConfig({ compareTo: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
                  <p className="text-[8px] text-slate-500">Connect the True and False ports separately. Only the matching branch executes.</p>
                </div>}
                {selectedNode.data.officeType === 'switch' && <div className="space-y-2 rounded-lg border border-amber-300/10 bg-amber-300/[.03] p-2">
                  <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-amber-200">Switch routing</p>
                  <label className="block text-[9px] text-slate-400">Value expression<input value={String(selectedNode.data.config.value || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ value: event.target.value })} placeholder="{{ trigger.status }}" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
                  <div className="space-y-2">
                    {((Array.isArray(selectedNode.data.config.cases) ? selectedNode.data.config.cases : []) as unknown[]).map((entry, index) => {
                      const current = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry as Record<string, unknown> : {}
                      return <div key={index} className="grid grid-cols-[1fr_1fr_auto] gap-1.5 rounded-lg bg-black/20 p-2">
                        <label className="min-w-0 text-[8px] text-slate-500">Port {index + 1}<input value={String(current.label || `Case ${index + 1}`)} disabled={!canManage} onChange={event => {
                          const cases = [...(Array.isArray(selectedNode.data.config.cases) ? selectedNode.data.config.cases : [])] as Array<Record<string, unknown>>
                          cases[index] = { ...current, label: event.target.value }
                          updateSelectedConfig({ cases })
                        }} className="mt-1 w-full rounded border border-white/10 bg-slate-900 px-2 py-1.5 text-[9px] text-white"/></label>
                        <label className="min-w-0 text-[8px] text-slate-500">Equals<input value={String(current.value ?? '')} disabled={!canManage} onChange={event => {
                          const cases = [...(Array.isArray(selectedNode.data.config.cases) ? selectedNode.data.config.cases : [])] as Array<Record<string, unknown>>
                          cases[index] = { ...current, value: event.target.value }
                          updateSelectedConfig({ cases })
                        }} className="mt-1 w-full rounded border border-white/10 bg-slate-900 px-2 py-1.5 font-mono text-[9px] text-white"/></label>
                        <button type="button" disabled={!canManage} aria-label={`Remove switch case ${index + 1}`} onClick={() => {
                          const cases = [...(Array.isArray(selectedNode.data.config.cases) ? selectedNode.data.config.cases : [])].filter((_item, itemIndex) => itemIndex !== index)
                          updateSelectedConfig({ cases })
                        }} className="self-end rounded border border-rose-300/15 px-2 py-1.5 text-[9px] text-rose-300">×</button>
                      </div>
                    })}
                    <button type="button" disabled={!canManage || (Array.isArray(selectedNode.data.config.cases) ? selectedNode.data.config.cases.length : 0) >= 20} onClick={() => {
                      const cases = [...(Array.isArray(selectedNode.data.config.cases) ? selectedNode.data.config.cases : []), { label: `Case ${(Array.isArray(selectedNode.data.config.cases) ? selectedNode.data.config.cases.length : 0) + 1}`, value: '' }]
                      updateSelectedConfig({ cases })
                    }} className="rounded-md border border-amber-300/20 px-2.5 py-1.5 text-[9px] text-amber-200 disabled:opacity-40">Add switch case</button>
                  </div>
                  <p className="text-[8px] text-slate-500">Each row creates a typed case output. Unmatched values use Default.</p>
                </div>}
                {selectedNode.data.officeType === 'classifier' && <div className="space-y-2 rounded-lg border border-fuchsia-300/10 bg-fuchsia-300/[.03] p-2">
                  <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-fuchsia-200">AI classification</p>
                  <label className="block text-[9px] text-slate-400">Default label<input maxLength={120} value={String(selectedNode.data.config.defaultLabel || 'unclassified')} disabled={!canManage} onChange={event => updateSelectedConfig({ defaultLabel: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
                  <div className="space-y-2">
                    {((Array.isArray(selectedNode.data.config.rules) ? selectedNode.data.config.rules : []) as unknown[]).map((entry, index) => {
                      const current = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry as Record<string, unknown> : {}
                      return <div key={index} className="flex items-center gap-2 rounded-lg bg-black/20 p-2">
                        <span className="w-14 shrink-0 text-[8px] text-slate-500">Case {index + 1}</span>
                        <input aria-label={`Classifier label ${index + 1}`} maxLength={120} value={String(current.label || '')} disabled={!canManage} onChange={event => {
                          const rules = [...(Array.isArray(selectedNode.data.config.rules) ? selectedNode.data.config.rules : [])] as Array<Record<string, unknown>>
                          rules[index] = { ...current, label: event.target.value }
                          updateSelectedConfig({ rules })
                        }} className="min-w-0 flex-1 rounded border border-white/10 bg-slate-900 px-2 py-1.5 text-[9px] text-white"/>
                        <button type="button" disabled={!canManage} aria-label={`Remove classifier label ${index + 1}`} onClick={() => {
                          const rules = [...(Array.isArray(selectedNode.data.config.rules) ? selectedNode.data.config.rules : [])].filter((_item, itemIndex) => itemIndex !== index)
                          updateSelectedConfig({ rules })
                        }} className="rounded border border-rose-300/15 px-2 py-1.5 text-[9px] text-rose-300">×</button>
                      </div>
                    })}
                    <button type="button" disabled={!canManage || (Array.isArray(selectedNode.data.config.rules) ? selectedNode.data.config.rules.length : 0) >= 20} onClick={() => {
                      const rules = [...(Array.isArray(selectedNode.data.config.rules) ? selectedNode.data.config.rules : []), { label: '' }]
                      updateSelectedConfig({ rules })
                    }} className="rounded-md border border-fuchsia-300/20 px-2.5 py-1.5 text-[9px] text-fuchsia-200 disabled:opacity-40">Add allowed label</button>
                  </div>
                  <p className="text-[8px] leading-4 text-slate-500">The assigned AI Employee may return only one of these labels. Each label creates a typed case output; unrecognized labels fail safely, and unmatched routing uses Default.</p>
                </div>}
                {selectedNode.data.officeType === 'approval' && <div className="space-y-2 rounded-lg border border-amber-300/10 bg-amber-300/[.03] p-2" data-testid="office-approval-config">
                  <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-amber-200">Human sign-off</p>
                  <label className="block text-[9px] text-slate-400">Message for the reviewer<textarea maxLength={4000} rows={3} value={String(selectedNode.data.config.message || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ message: event.target.value })} placeholder="What should the manager check before approving?" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
                  <label className="block text-[9px] text-slate-400">Expires in (minutes, 5–20160, blank = never expires)<input type="number" min={5} max={20160} value={typeof selectedNode.data.config.expiresInMinutes === 'number' && Number.isFinite(selectedNode.data.config.expiresInMinutes) ? String(selectedNode.data.config.expiresInMinutes) : ''} disabled={!canManage} onChange={event => {
                    const raw = event.target.value.trim()
                    if (raw === '') {
                      const nextConfig = { ...selectedNode.data.config }; delete nextConfig.expiresInMinutes
                      setNodes(current => current.map(node => node.id === selectedNode.id ? { ...node, data: { ...node.data, config: nextConfig } } : node))
                      setConfigText(JSON.stringify(nextConfig, null, 2))
                      return
                    }
                    const minutes = Math.floor(Number(raw))
                    if (!Number.isFinite(minutes) || minutes <= 0) return
                    updateSelectedConfig({ expiresInMinutes: Math.min(20160, Math.max(5, minutes)) })
                  }} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
                  <p className="text-[8px] leading-4 text-slate-500">When the deadline passes, the worker expires the request and the run fails with OFFICE_APPROVAL_EXPIRED — the workflow can never resume through a stale approval.</p>
                </div>}
                {['loop', 'filter'].includes(selectedNode.data.officeType) && <div className="space-y-2 rounded-lg border border-sky-300/10 bg-sky-300/[.03] p-2">
                  <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-sky-200">{selectedNode.data.officeType === 'loop' ? 'Loop over items' : 'Filter array'}</p>
                  <label className="block text-[9px] text-slate-400">Array expression<input value={String(selectedNode.data.config.items || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ items: event.target.value })} placeholder="{{ trigger.items }}" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
                  {selectedNode.data.officeType === 'filter' && <>
                    <label className="block text-[9px] text-slate-400">Item value path<input value={String(selectedNode.data.config.valuePath || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ valuePath: event.target.value })} placeholder="status" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
                    <label className="block text-[9px] text-slate-400">Comparison<select value={String(selectedNode.data.config.operator || 'equals')} disabled={!canManage} onChange={event => updateSelectedConfig({ operator: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">{['equals','not_equals','contains','greater_than','less_than','exists','not_exists'].map(op => <option key={op} value={op}>{op.replaceAll('_',' ')}</option>)}</select></label>
                    <label className="block text-[9px] text-slate-400">Compare against<input value={String(selectedNode.data.config.compareTo ?? '')} disabled={!canManage} onChange={event => updateSelectedConfig({ compareTo: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
                  </>}
                  {selectedNode.data.officeType === 'loop' && <p className="text-[8px] leading-4 text-slate-500">Maps each item with loop.item and loop.index. Maximum 200 items per run.</p>}
                </div>}
                {['store', 'retrieve'].includes(selectedNode.data.officeType) && <div className="space-y-2 rounded-lg border border-sky-300/10 bg-sky-300/[.03] p-2">
                  <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-sky-200">{selectedNode.data.officeType === 'store' ? 'Persist workflow value' : 'Retrieve workflow value'}</p>
                  <label className="block text-[9px] text-slate-400">Storage key<input maxLength={160} value={String(selectedNode.data.config.key || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ key: event.target.value })} placeholder="customer:{{ trigger.customerId }}" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
                  {selectedNode.data.officeType === 'store' && <label className="block text-[9px] text-slate-400">Value to persist<textarea rows={3} value={String(selectedNode.data.config.value || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ value: event.target.value })} placeholder="{{ trigger }}" className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>}
                  <p className="text-[8px] text-slate-500">Values are isolated by organization and workflow.</p>
                </div>}
                {selectedNode.data.officeType === 'notification' && <div className="space-y-2 rounded-lg border border-orange-300/10 bg-orange-300/[.03] p-2">
                  <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-orange-200">Office notification</p>
                  <label className="block text-[9px] text-slate-400">Title<input maxLength={200} value={String(selectedNode.data.config.title || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ title: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
                  <label className="block text-[9px] text-slate-400">Message<textarea rows={3} value={String(selectedNode.data.config.message || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ message: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
                  <label className="block text-[9px] text-slate-400">Severity<select value={String(selectedNode.data.config.severity || 'info')} disabled={!canManage} onChange={event => updateSelectedConfig({ severity: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">{['info','success','warning','error'].map(item => <option key={item} value={item}>{item}</option>)}</select></label>
                </div>}
                {selectedNode.data.officeType === 'approval' && <div className="space-y-2 rounded-lg border border-orange-300/10 bg-orange-300/[.03] p-2">
                  <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-orange-200">Human approval checkpoint</p>
                  <label className="block text-[9px] text-slate-400">Approval title<input maxLength={200} value={String(selectedNode.data.config.title || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ title: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
                  <label className="block text-[9px] text-slate-400">Review context<textarea rows={3} value={String(selectedNode.data.config.message || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ message: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
                </div>}
                {selectedNode.data.officeType === 'report' && <div className="space-y-2 rounded-lg border border-slate-300/10 bg-slate-300/[.03] p-2">
                  <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-slate-200">Office report</p>
                  <label className="block text-[9px] text-slate-400">Report title<input maxLength={200} value={String(selectedNode.data.config.title || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ title: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
                  <label className="block text-[9px] text-slate-400">Format<select value={String(selectedNode.data.config.format || 'plain')} disabled={!canManage} onChange={event => updateSelectedConfig({ format: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"><option value="plain">Plain text</option><option value="markdown">Markdown</option></select></label>
                  <label className="block text-[9px] text-slate-400">Report body<textarea rows={5} value={String(selectedNode.data.config.body || '')} disabled={!canManage} onChange={event => updateSelectedConfig({ body: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
                </div>}
                {selectedNode.data.officeType === 'external_api_response' && <div className="space-y-2 rounded-lg border border-slate-300/10 bg-slate-300/[.03] p-2">
                  <p className="text-[9px] font-semibold uppercase tracking-[.12em] text-slate-200">External API response</p>
                  <label className="block text-[9px] text-slate-400">Response status<input type="number" min={100} max={599} value={Number(selectedNode.data.config.status || 200)} disabled={!canManage} onChange={event => updateSelectedConfig({ status: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/></label>
                  <label className="block text-[9px] text-slate-400">Response body<textarea rows={4} value={String(selectedNode.data.config.body ?? selectedNode.data.config.value ?? '')} disabled={!canManage} onChange={event => updateSelectedConfig({ body: event.target.value })} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 font-mono text-[10px] text-white"/></label>
                </div>}
                <label className="block pt-1 text-[9px] text-slate-400">Configuration (JSON)</label>
                <textarea rows={10} value={configText} readOnly={!canManage} onChange={event => setConfigText(event.target.value)} spellCheck={false} className="w-full rounded-lg border border-white/10 bg-slate-900 p-2 font-mono text-[10px] text-slate-200"/>
                {configError && <p role="alert" className="text-[9px] text-rose-300">{configError}</p>}
                <button type="button" onClick={applyConfig} disabled={!canManage} className="w-full rounded-lg border border-violet-300/20 bg-violet-300/10 px-3 py-2 text-[10px] font-semibold text-violet-100">Apply configuration</button>
                <button type="button" onClick={() => { setNodes(current => current.filter(node => node.id !== selectedNode.id)); setEdges(current => current.filter(edge => edge.source !== selectedNode.id && edge.target !== selectedNode.id)); setSelectedNodeId(null) }} className="w-full rounded-lg border border-rose-300/20 px-3 py-2 text-[10px] text-rose-200">Remove node</button>
              </div>
            ) : <p className="rounded-xl border border-dashed border-white/10 p-4 text-[10px] text-slate-500">Select a node to edit its label and configuration.</p>}
          </div>

          <div className="rounded-xl border border-white/10 bg-slate-950/70 p-3">
            <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.14em] text-cyan-200"><Webhook className="h-3.5 w-3.5"/>Webhook triggers</div>
            <label htmlFor="office-webhook-trigger-node" className="mb-1 block text-[9px] text-slate-400">Webhook Trigger node</label>
            <select id="office-webhook-trigger-node" value={webhookNodeId} onChange={event => setWebhookNodeId(event.target.value)} disabled={!canManage || webhookTriggerNodes.length === 0} className="mb-2 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white disabled:opacity-40">
              {webhookTriggerNodes.length === 0 ? <option value="">Add a Webhook Trigger node first</option> : webhookTriggerNodes.map(node => <option key={node.id} value={node.id}>{node.data.label}</option>)}
            </select>
            <div className="flex gap-2"><input value={webhookName} onChange={event => setWebhookName(event.target.value)} maxLength={120} className="min-w-0 flex-1 rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white"/><button type="button" onClick={() => void createWebhook()} disabled={!canManage || !webhookNodeId || busy !== null || workflow.status !== 'active'} className="rounded-lg bg-cyan-700 px-2.5 text-[10px] font-semibold text-white disabled:opacity-40">Create</button></div>
            {newWebhookPath && <div className="mt-2 break-all rounded-lg border border-amber-300/20 bg-amber-300/5 p-2 text-[9px] text-amber-100"><p className="mb-1 font-semibold">Copy this secret URL now</p>{newWebhookPath}<button type="button" onClick={() => { void navigator.clipboard.writeText(new URL(newWebhookPath, window.location.origin).toString()).then(() => toast.success('Webhook URL copied')).catch(() => toast.error('Clipboard access was denied')) }} className="mt-2 block rounded-md bg-amber-300/10 px-2 py-1 text-[9px]">Copy URL</button></div>}
            {webhooks.map(webhook => <div key={webhook.id} className="mt-2 flex items-center gap-2 rounded-md border border-white/5 bg-white/[.03] px-2 py-1.5 text-[9px] text-slate-400">
              <span className={webhook.is_active ? 'h-1.5 w-1.5 rounded-full bg-emerald-400' : 'h-1.5 w-1.5 rounded-full bg-slate-500'} />
              <span className="min-w-0 flex-1 truncate">{webhook.name}<span className="ml-1 text-slate-600">· {webhookTriggerNodes.find(node => node.id === webhook.node_id)?.data.label || webhook.node_id || 'unbound trigger'}</span></span>
              <span className="shrink-0">{webhook.trigger_count} events</span>
              <span className="shrink-0 text-slate-500">{webhook.is_active ? 'Active' : 'Paused'}</span>
              <button type="button" disabled={!canManage || webhookUpdatingId !== null || workflow.status !== 'active'} onClick={() => void setWebhookActive(webhook.id, !webhook.is_active)} className="shrink-0 rounded border border-white/10 px-2 py-1 text-slate-300 disabled:opacity-40">{webhookUpdatingId === webhook.id ? 'Saving…' : webhook.is_active ? 'Pause' : 'Resume'}</button>
            </div>)}
          </div>

          {eventTriggerNodes.length > 0 && <div className="rounded-xl border border-white/10 bg-slate-950/70 p-3">
            <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.14em] text-cyan-200"><Activity className="h-3.5 w-3.5"/>Event trigger test</div>
            <label htmlFor="office-event-trigger-node" className="mb-1 block text-[9px] text-slate-400">Event Trigger node</label>
            <select id="office-event-trigger-node" value={eventNodeId} onChange={event => setEventNodeId(event.target.value)} disabled={!canManage} className="mb-2 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white">
              {eventTriggerNodes.map(node => <option key={node.id} value={node.id}>{node.data.label} · {String(node.data.config.eventName || 'unnamed event')}</option>)}
            </select>
            <p className="mb-2 text-[9px] text-slate-400">Dispatches the configured Event Trigger node in this published Office workflow.</p>
            <textarea rows={3} value={eventPayload} onChange={event => setEventPayload(event.target.value)} spellCheck={false} className="w-full rounded-lg border border-white/10 bg-slate-900 p-2 font-mono text-[9px] text-slate-200"/>
            <button type="button" onClick={() => void dispatchEvent()} disabled={!canManage || eventBusy || workflow.status !== 'active'} className="mt-2 w-full rounded-lg bg-cyan-700 px-3 py-2 text-[10px] font-semibold text-white disabled:opacity-40">{eventBusy ? 'Dispatching…' : 'Dispatch event'}</button>
          </div>}
          <div className="rounded-xl border border-white/10 bg-slate-950/70 p-3">
            <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.14em] text-emerald-200"><Clock3 className="h-3.5 w-3.5"/>Manual trigger</div>
            <label htmlFor="office-manual-trigger-node" className="mb-1 block text-[9px] text-slate-400">Manual Trigger node</label>
            <select id="office-manual-trigger-node" value={manualNodeId} onChange={event => setManualNodeId(event.target.value)} disabled={!canManage || manualTriggerNodes.length === 0} className="mb-2 w-full rounded-lg border border-white/10 bg-slate-900 px-2 py-2 text-[10px] text-white disabled:opacity-40">
              {manualTriggerNodes.length === 0 ? <option value="">Add a Manual Trigger node first</option> : manualTriggerNodes.map(node => <option key={node.id} value={node.id}>{node.data.label}</option>)}
            </select>
            <textarea rows={4} value={runPayload} onChange={event => setRunPayload(event.target.value)} spellCheck={false} className="w-full rounded-lg border border-white/10 bg-slate-900 p-2 font-mono text-[9px] text-slate-200"/>
            <p className="mt-1 text-[9px] text-slate-500">JSON object passed only to the selected Manual Trigger and available to downstream nodes as {'{{trigger}}'}.</p>
          </div>

          {canManage && <div className="rounded-xl border border-white/10 bg-slate-950/70 p-3">
            <div className="mb-2 flex items-center justify-between gap-2"><div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.14em] text-amber-200"><Activity className="h-3.5 w-3.5"/>Office notifications</div><button type="button" onClick={() => void refreshOfficeNotifications()} className="text-[9px] text-violet-300">Refresh</button></div>
            {officeNotificationsError && <p role="status" className="mb-2 text-[9px] text-rose-300">{officeNotificationsError}</p>}
            {officeNotifications.length === 0 ? <p className="text-[9px] text-slate-500">No office notifications recorded for this workflow.</p> : <div className="max-h-52 space-y-1.5 overflow-y-auto">
              {officeNotifications.map(notification => <article key={notification.id} className="rounded-lg border border-white/5 bg-white/[.03] p-2">
                <div className="flex items-center justify-between gap-2"><span className="min-w-0 flex-1 truncate text-[10px] font-semibold text-slate-200">{notification.title}</span><span className={notification.severity === 'error' ? 'text-[8px] text-rose-300' : notification.severity === 'warning' ? 'text-[8px] text-amber-300' : notification.severity === 'success' ? 'text-[8px] text-emerald-300' : 'text-[8px] text-cyan-300'}>{notification.severity}</span></div>
                {notification.message && <p className="mt-1 whitespace-pre-wrap break-words text-[9px] text-slate-400">{notification.message}</p>}
                <p className="mt-1 text-[8px] text-slate-600">{new Date(notification.created_at).toLocaleString()} · {notification.run_id.slice(0, 14)}</p>
              </article>)}
            </div>}
          </div>}
          <div className="rounded-xl border border-white/10 bg-slate-950/70 p-3">
            <div className="mb-2 flex items-center justify-between gap-2"><div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.14em] text-slate-200"><Activity className="h-3.5 w-3.5"/>Execution history</div><button type="button" onClick={() => void refreshRuns()} className="text-[9px] text-violet-300">Refresh</button></div>
            {runsError && <p role="status" className="mb-2 text-[9px] text-rose-300">{runsError}</p>}
            {runs.length === 0 ? <p className="text-[9px] text-slate-500">No office runs yet.</p> : <div className="max-h-44 space-y-1.5 overflow-y-auto">{runs.map(run => <button type="button" key={run.id} onClick={() => void inspectRun(run.id)} aria-pressed={selectedRunId === run.id} className={`block w-full rounded-lg border p-2 text-left ${selectedRunId === run.id ? 'border-violet-300/30 bg-violet-300/10' : 'border-white/5 bg-white/[.03]'}`}><div className="flex items-center justify-between gap-2"><span className="font-mono text-[8px] text-slate-400">{run.id.slice(0,18)}</span><span className={run.status === 'completed' ? 'text-[9px] text-emerald-300' : run.status === 'failed' || run.status === 'outcome_unknown' ? 'text-[9px] text-rose-300' : run.status === 'waiting_approval' ? 'text-[9px] text-amber-300' : 'text-[9px] text-cyan-300'}>{run.status.replaceAll('_',' ')}</span></div><p className="mt-1 text-[8px] text-slate-500">{run.trigger_type} · attempt {run.attempt} · {new Date(run.created_at).toLocaleString()}</p>{run.error_code && <p className="mt-1 text-[8px] text-rose-300">{run.error_code}: {run.error_message}</p>}</button>)}</div>}
            {selectedRunId && <div className="mt-3 rounded-lg border border-violet-300/15 bg-black/20 p-2">
              <div className="mb-2 flex items-center justify-between"><span className="text-[9px] font-semibold text-violet-200">Run detail · {selectedRunId.slice(0,16)}</span><button type="button" onClick={() => { setSelectedRunId(null); setRunDetail(null); setRunDetailError(null); runDetailGeneration.current += 1 }} className="text-[9px] text-slate-500">Close</button></div>
              {runDetailError && <p role="status" className="text-[9px] text-rose-300">{runDetailError}</p>}
              {!runDetail && !runDetailError && <p className="text-[9px] text-slate-500">Loading node execution details…</p>}
              {runDetail && <div className="space-y-2">
                {runDetail.run.status === 'failed' && <button type="button" disabled={!canManage || retryingRunId !== null} onClick={() => void retryOfficeRun(runDetail.run.id)} className="w-full rounded-md border border-cyan-300/20 bg-cyan-300/10 px-2 py-2 text-[9px] font-semibold text-cyan-100 disabled:opacity-40">{retryingRunId === runDetail.run.id ? 'Queueing safe retry…' : 'Retry failed run'}</button>}
                {['queued','running','waiting_approval'].includes(runDetail.run.status) && <button type="button" disabled={!canManage || cancellingRunId !== null} onClick={() => void cancelOfficeRun(runDetail.run.id)} className="w-full rounded-md border border-rose-300/20 bg-rose-300/10 px-2 py-2 text-[9px] font-semibold text-rose-100 disabled:opacity-40">{cancellingRunId === runDetail.run.id ? 'Cancelling…' : 'Cancel office run'}</button>}
                <div className="max-h-72 space-y-2 overflow-y-auto">
                {runDetail.steps.map(step => <div key={step.node_id} className="rounded-md border border-white/5 bg-white/[.03] p-2">
                  <div className="flex items-center justify-between gap-2"><span className="text-[9px] font-semibold text-slate-200">{step.node_id}</span><span className={step.status === 'succeeded' ? 'text-[8px] text-emerald-300' : step.status === 'failed' ? 'text-[8px] text-rose-300' : step.status === 'waiting_approval' ? 'text-[8px] text-amber-300' : 'text-[8px] text-slate-400'}>{step.status}</span></div>
                  <p className="mt-1 text-[8px] text-slate-500">{step.node_type} · position {step.position + 1}</p>
                  {step.error_code && <p className="mt-1 break-words text-[8px] text-rose-300">{step.error_code}: {step.error_message}</p>}
                  {step.output !== null && step.output !== undefined && <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words rounded bg-black/20 p-1.5 text-[8px] text-slate-400">{JSON.stringify(step.output, null, 2)}</pre>}
                </div>)}
                </div>
              </div>}
            </div>}
          </div>

          {approvals.length > 0 && <div className="rounded-xl border border-amber-300/20 bg-amber-300/5 p-3">
            <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.14em] text-amber-200"><ShieldCheck className="h-3.5 w-3.5"/>Pending office approvals</div>
            {approvals.map(approval => <div key={approval.id} className="mb-2 rounded-lg border border-amber-300/10 bg-black/20 p-2"><p className="text-[10px] font-semibold text-white">{approval.title}</p><p className="mt-1 text-[9px] text-slate-400">{approval.message}</p><p className="mt-1 font-mono text-[8px] text-slate-500">{approval.run_id}</p>
              {feedbackApprovalId === approval.id && <div className="mt-2">
                <label className="text-[9px] font-semibold text-amber-200" htmlFor={`studio-feedback-${approval.id}`}>Feedback for the AI employee</label>
                <textarea id={`studio-feedback-${approval.id}`} value={feedbackText} onChange={event => setFeedbackText(event.target.value)} rows={3} maxLength={4000} placeholder="e.g. Make it shorter and offer a 10% discount instead" className="mt-1 w-full rounded-md border border-amber-300/20 bg-black/30 p-2 text-[10px] text-slate-200"/>
                <div className="mt-1 flex justify-end gap-2">
                  <button type="button" onClick={() => setFeedbackApprovalId(null)} className="rounded-md border border-white/10 px-2 py-1 text-[9px] text-slate-400">Cancel</button>
                  <button type="button" disabled={feedbackText.trim().length === 0} onClick={() => void resolveApproval(approval.id, 'sent_back', feedbackText.trim())} className="rounded-md bg-amber-500/90 px-2 py-1 text-[9px] font-semibold text-black disabled:opacity-50">Send back</button>
                </div>
              </div>}
              <div className="mt-2 flex gap-2"><button type="button" onClick={() => void resolveApproval(approval.id, 'approved')} disabled={!canManage} className="rounded-md bg-emerald-700 px-2 py-1 text-[9px] text-white">Approve</button><button type="button" onClick={() => { setFeedbackApprovalId(feedbackApprovalId === approval.id ? null : approval.id); setFeedbackText('') }} disabled={!canManage} className="rounded-md border border-amber-300/30 px-2 py-1 text-[9px] text-amber-200">Revise…</button><button type="button" onClick={() => void resolveApproval(approval.id, 'rejected')} disabled={!canManage} className="rounded-md bg-rose-900 px-2 py-1 text-[9px] text-white">Reject</button></div></div>)}
          </div>}
        </aside>
      </div>
    </section>
  )
}
