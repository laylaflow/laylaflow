'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow, Background, Controls, MiniMap, addEdge,
  useNodesState, useEdgesState, type Connection,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { Activity, Check, Clock3, Play, Plus, Save, Webhook, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import {
  buildFlowDefinition, defaultConfig, NODE_COLORS, PALETTE, toFlowEdges, toFlowNodes,
  type Approval, type CatalogApp, type FlowData, type FlowNode, type OfficeAgentRole,
  type OfficeCredential, type OfficeMember, type OfficeNotification,
  type OfficeNodeType, type OfficeProject, type OfficeRun, type OfficeRunDetail, type OfficeWorkflowSummary,
} from './office-flow-model'
import { officeNodeTypes } from './office-flow-node'
import { OfficeNodeConfigPanel } from './office-node-config-panel'
import { OfficeApprovalsPanel, OfficeExecutionHistoryPanel, OfficeNotificationsPanel } from './office-run-panels'

export type { OfficeWorkflowSummary } from './office-flow-model'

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

  const removeSelectedNode = () => {
    if (!selectedNode) return
    setNodes(current => current.filter(node => node.id !== selectedNode.id))
    setEdges(current => current.filter(edge => edge.source !== selectedNode.id && edge.target !== selectedNode.id))
    setSelectedNodeId(null)
  }

  const saveChanges = async (): Promise<OfficeWorkflowSummary | null> => {
    if (busy) return null
    setBusy('save')
    try {
      const result = await api.patch<OfficeWorkflowSummary>(`/api/v1/virtual-office/workflows/${encodeURIComponent(workflow.id)}`, {
        expectedVersion: workflow.version,
        name: workflow.name,
        description: workflow.description,
        definition: buildFlowDefinition(nodes, edges),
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

  const closeRunDetail = () => {
    setSelectedRunId(null)
    setRunDetail(null)
    setRunDetailError(null)
    runDetailGeneration.current += 1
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
          <OfficeNodeConfigPanel
            selectedNode={selectedNode}
            canManage={canManage}
            setNodes={setNodes}
            configText={configText}
            setConfigText={setConfigText}
            configError={configError}
            updateSelectedConfig={updateSelectedConfig}
            applyConfig={applyConfig}
            onRemoveNode={removeSelectedNode}
            officeCredentials={officeCredentials}
            officeCredentialsError={officeCredentialsError}
            agentRoles={agentRoles}
            agentRolesError={agentRolesError}
            officeProjects={officeProjects}
            officeProjectsError={officeProjectsError}
            officeMembers={officeMembers}
            officeMembersError={officeMembersError}
            appCatalog={appCatalog}
            appCatalogError={appCatalogError}
          />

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

          {canManage && <OfficeNotificationsPanel
            officeNotifications={officeNotifications}
            officeNotificationsError={officeNotificationsError}
            refreshOfficeNotifications={refreshOfficeNotifications}
          />}
          <OfficeExecutionHistoryPanel
            canManage={canManage}
            runs={runs}
            runsError={runsError}
            refreshRuns={refreshRuns}
            inspectRun={inspectRun}
            selectedRunId={selectedRunId}
            closeRunDetail={closeRunDetail}
            runDetail={runDetail}
            runDetailError={runDetailError}
            retryingRunId={retryingRunId}
            retryOfficeRun={retryOfficeRun}
            cancellingRunId={cancellingRunId}
            cancelOfficeRun={cancelOfficeRun}
          />
          <OfficeApprovalsPanel
            canManage={canManage}
            approvals={approvals}
            feedbackApprovalId={feedbackApprovalId}
            setFeedbackApprovalId={setFeedbackApprovalId}
            feedbackText={feedbackText}
            setFeedbackText={setFeedbackText}
            resolveApproval={resolveApproval}
          />
        </aside>
      </div>
    </section>
  )
}
