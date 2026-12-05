'use client'

// ===== Virtual Office — Office Node Studio =====
//
// The workflow graph for the office pipeline: every step targets a desk
// role. Step 1 routes to the Front Desk Triage desk, Step 2 to Research,
// Step 3 to Drafting, Step 4 pauses at the Executive Approval desk and
// Step 5 executes at Execution & Dispatch. A desk that is currently an
// OPEN_SEAT raises a guardrail warning right on its step.

import { StoppedRunsCard, type ResumeResult } from './stopped-runs-card'
import { ApprovalSettingsCard } from './approval-settings-card'
import { IntakeFormCard } from './intake-form-card'
import { WhatsappChannelCard } from './whatsapp-channel-card'
import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import type {
  AIEmployee, DeskFailurePolicy, ActionNodeConfig, AgentNodeConfig, AppActionConfig, HttpNodeConfig, OfficeDesk, OfficeNodeConnection,
  OfficeRun, OfficeWorkflowNode, TriggerWebhookConfig, TriggerScheduleConfig, TriggerEventConfig, WorkflowNodeType,
} from '@/lib/office-types'
import { AppStepFields, EMPTY_APP } from './app-step-fields'
import { EMPTY_EVENT, EventTriggerFields } from './event-trigger-fields'
import { eventTriggerGap } from '@/lib/office-event-gap'
import { validateCron } from '@/services/cron'
import { OFFICE_PIPELINE } from '@/lib/office-types'
import { AlertTriangle, ArrowRight, Bot, Check, Clock, Cog, Crown, Globe, Loader2, Play, Plus, Send, ShieldAlert, Trash2, Webhook, Wrench, X } from 'lucide-react'

interface OfficeNodeStudioProps {
  desksByCode: Map<string, OfficeDesk>
  agentsById: Map<string, AIEmployee>
  activeRun: OfficeRun | null
  pendingApprovals: OfficeRun[]
  selectedDeskId: string | null
  onSelectDesk: (deskId: string) => void
  onStartRun: (subject: string) => Promise<boolean>
  onDecide: (runId: string, decision: 'approve' | 'reject') => Promise<boolean>
  decidingRunId: string | null
  /** Runs to show when they stopped, and the action that resumes one a restart interrupted. */
  stoppedRuns?: OfficeRun[]
  onResumeRun?: (runId: string, confirmed: boolean) => Promise<ResumeResult>
  compact?: boolean
  // Node engine graph (persisted in office_workflow_nodes / office_node_connections).
  nodes?: OfficeWorkflowNode[]
  connections?: OfficeNodeConnection[]
  onCreateNode?: (input: { type: WorkflowNodeType; label?: string; deskCode?: string; config?: unknown }) => Promise<boolean>
  onUpdateNode?: (nodeId: string, patch: { label?: string; deskCode?: string | null; config?: unknown }) => Promise<boolean>
  onDeleteNode?: (nodeId: string) => Promise<boolean>
  onConnectNodes?: (sourceNodeId: string, targetNodeId: string, label?: string, condition?: string, handoffNote?: string) => Promise<boolean>
  onDeleteConnection?: (connectionId: string) => Promise<boolean>
  onSendSampleWebhook?: () => Promise<boolean>
}

const STATUS_BADGE: Record<OfficeDesk['status'], { label: string; className: string }> = {
  OPEN_SEAT: { label: 'Open seat', className: 'bg-amber-100 text-amber-800' },
  IDLE: { label: 'Idle', className: 'bg-slate-100 text-slate-600' },
  WORKING: { label: 'Working', className: 'bg-emerald-100 text-emerald-700' },
  WAITING_APPROVAL: { label: 'Awaiting sign-off', className: 'bg-amber-100 text-amber-700' },
  ERROR: { label: 'Error', className: 'bg-red-100 text-red-700' },
}

export function OfficeNodeStudio({
  desksByCode,
  agentsById,
  activeRun,
  pendingApprovals,
  selectedDeskId,
  onSelectDesk,
  onStartRun,
  onDecide,
  decidingRunId,
  stoppedRuns,
  onResumeRun,
  compact = false,
  nodes,
  connections,
  onCreateNode,
  onUpdateNode,
  onDeleteNode,
  onConnectNodes,
  onDeleteConnection,
  onSendSampleWebhook,
}: OfficeNodeStudioProps) {
  const [subject, setSubject] = useState('Website contact form — enterprise pricing question')
  const [starting, setStarting] = useState(false)

  const startRun = async () => {
    setStarting(true)
    await onStartRun(subject.trim() || 'Intake request')
    setStarting(false)
  }

  return (
    <div className="space-y-4" data-testid="office-node-studio">
      {/* Test run launcher */}
      <Card className="border-slate-200">
        <CardContent className="flex flex-col gap-2 p-4 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label htmlFor="studio-subject" className="text-sm font-medium text-slate-700">Intake subject</label>
            <Input
              id="studio-subject"
              value={subject}
              onChange={e => setSubject(e.target.value)}
              placeholder="What just arrived at the front desk?"
              className="mt-1"
            />
          </div>
          <Button onClick={() => void startRun()} disabled={starting || Boolean(activeRun)}>
            {starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            {activeRun ? 'A run is in flight' : 'Fire test run'}
          </Button>
        </CardContent>
      </Card>

      {/* Pipeline steps targeting desk roles */}
      <ol className="space-y-3">
        {OFFICE_PIPELINE.map((step, index) => {
          const desk = desksByCode.get(step.deskCode)
          const agent = desk?.assignedAgentId ? agentsById.get(desk.assignedAgentId) ?? null : null
          const isActiveStage = activeRun?.currentStage === step.stage
          const isDone = activeRun
            ? OFFICE_PIPELINE.findIndex(s => s.stage === activeRun.currentStage) > index || activeRun.currentStage === 'done'
            : false
          const selected = Boolean(desk && selectedDeskId === desk.id)
          const statusBadge = desk ? STATUS_BADGE[desk.status] : null

          return (
            <li key={step.stage}>
              <Card
                className={cn(
                  'cursor-pointer border transition-all',
                  selected ? 'border-violet-400 ring-1 ring-violet-300' : 'border-slate-200 hover:border-slate-300',
                  isActiveStage && 'border-violet-500 shadow-[0_0_0_3px_rgba(124,58,237,0.12)]',
                )}
                onClick={() => desk && onSelectDesk(desk.id)}
              >
                <CardContent className={cn('p-4', compact && 'p-3')}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cn(
                      'flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold',
                      isDone ? 'bg-emerald-100 text-emerald-700' : isActiveStage ? 'bg-violet-600 text-white' : 'bg-slate-100 text-slate-600',
                    )}>
                      {isDone ? <Check className="h-3.5 w-3.5" /> : index + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-slate-800">{step.label}</p>
                      <p className="truncate text-xs text-slate-500">{step.description}</p>
                    </div>
                    {desk && statusBadge && (
                      <Badge className={cn('border-0', statusBadge.className)}>{desk.deskCode} · {statusBadge.label}</Badge>
                    )}
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-2 pl-9">
                    {agent ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-violet-50 px-2.5 py-1 text-xs font-medium text-violet-700">
                        <Bot className="h-3.5 w-3.5" />
                        {agent.name} · {agent.model}
                        {desk?.autonomyTier === 'SUPERVISED' && <ShieldAlert className="h-3.5 w-3.5 text-amber-500" aria-label="Supervised tier" />}
                        {desk?.autonomyTier === 'HUMAN_AUTHORITY' && <Crown className="h-3.5 w-3.5 text-amber-500" aria-label="Human authority" />}
                      </span>
                    ) : desk?.autonomyTier === 'HUMAN_AUTHORITY' ? (
                      // The executive desk is pre-seated with the workspace
                      // owner — it is never an open seat, so no guardrail here.
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
                        <Crown className="h-3.5 w-3.5 text-amber-500" />
                        Human authority — the workspace owner decides at this desk: Approve / Edit &amp; Approve / Reject
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        Guardrail: {step.deskCode} is an OPEN_SEAT — assign an AI Employee to this desk before runs can pass
                      </span>
                    )}
                    {isActiveStage && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-violet-600 px-2.5 py-1 text-[11px] font-semibold text-white">
                        <ArrowRight className="h-3 w-3" />
                        Packet at this desk
                      </span>
                    )}
                  </div>

                  {/* Approval cards inside step 4 */}
                  {step.stage === 'approval' && pendingApprovals.length > 0 && (
                    <div className="mt-3 space-y-2 pl-9">
                      {pendingApprovals.map(run => (
                        <div key={run.id} className="rounded-lg border border-amber-200 bg-amber-50/60 p-3">
                          <p className="text-xs font-semibold text-amber-900">{run.workflowName ? `${run.workflowName}: ` : ''}{run.subject}</p>
                          <p className="mt-1 line-clamp-3 text-xs text-slate-600">{run.draftSummary}</p>
                          <div className="mt-2 flex gap-2">
                            <Button size="sm" className="h-7 bg-emerald-600 hover:bg-emerald-500" disabled={decidingRunId === run.id}
                              onClick={e => { e.stopPropagation(); void onDecide(run.id, 'approve') }}>
                              {decidingRunId === run.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                              Approve
                            </Button>
                            <Button size="sm" variant="outline" className="h-7 border-red-300 text-red-700 hover:bg-red-50" disabled={decidingRunId === run.id}
                              onClick={e => { e.stopPropagation(); void onDecide(run.id, 'reject') }}>
                              <X className="h-3 w-3" />
                              Reject
                            </Button>
                            <p className="self-center text-[11px] text-slate-400">Edit &amp; approve from the desk in the Executive &amp; Approval Office.</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </li>
          )
        })}
      </ol>

      {stoppedRuns && onResumeRun && <StoppedRunsCard runs={stoppedRuns} onResume={onResumeRun} />}

      <ApprovalSettingsCard />

      <IntakeFormCard />

      <WhatsappChannelCard />

      {/* ── Execution graph: persisted nodes + directed connections ── */}
      {nodes && connections && (
        <NodeGraphEditor
          nodes={nodes}
          connections={connections}
          desksByCode={desksByCode}
          agentsById={agentsById}
          compact={compact}
          onSelectDesk={onSelectDesk}
          onCreateNode={onCreateNode}
          onUpdateNode={onUpdateNode}
          onDeleteNode={onDeleteNode}
          onConnectNodes={onConnectNodes}
          onDeleteConnection={onDeleteConnection}
          onSendSampleWebhook={onSendSampleWebhook}
        />
      )}
    </div>
  )
}

// ─── Node graph editor (typed nodes, directed connections) ──

const NODE_TYPE_META: Record<WorkflowNodeType, { label: string; icon: React.ElementType; className: string }> = {
  trigger_webhook: { label: 'Trigger Webhook', icon: Webhook, className: 'bg-teal-100 text-teal-700' },
  trigger_schedule: { label: 'Trigger Schedule', icon: Clock, className: 'bg-amber-100 text-amber-700' },
  trigger_event: { label: 'Trigger App event', icon: Webhook, className: 'bg-rose-100 text-rose-700' },
  agent: { label: 'Agent', icon: Bot, className: 'bg-violet-100 text-violet-700' },
  http: { label: 'HTTP', icon: Globe, className: 'bg-sky-100 text-sky-700' },
  action: { label: 'Action', icon: Wrench, className: 'bg-emerald-100 text-emerald-700' },
}

/** A message, record or app step that has no app configured: the run fails there by design. */
function needsApp(node: OfficeWorkflowNode): boolean {
  if (node.type !== 'action') return false
  const config = node.config as ActionNodeConfig
  return (config.actionKind === 'send_message' || config.actionKind === 'update_record' || config.actionKind === 'app_action') && !config.app
}

function nodeConfigSummary(node: OfficeWorkflowNode): string {
  const config = node.config as unknown as Record<string, unknown>
  if (node.type === 'trigger_webhook') return `POST ${String(config.endpointPath || '/api/webhooks/office/intake')}`
  if (node.type === 'trigger_event') return eventTriggerGap(config as unknown as Partial<TriggerEventConfig>) ? 'App event — not set up yet (checks nothing)' : `new ${String(config.integration)} event · every ${Math.round(Number(config.pollIntervalSeconds || 300) / 60)} min`
  if (node.type === 'trigger_schedule') return `cron ${String(config.cron || '?')} · ${String(config.timezone || 'UTC')}`
  if (node.type === 'agent') return `${String(config.deskId || '?')} · ${(config as unknown as AgentNodeConfig).useSharedMemory ? 'shared memory' : 'own memory'} · ${String(config.maxTurns ?? 3)} turns`
  if (node.type === 'http') {
    const url = String(config.url || '')
    return url ? `${String(config.method)} ${url}` : `${String(config.method)} — url not configured (step is skipped)`
  }
  const action = config as unknown as ActionNodeConfig
  return `${action.actionKind}${action.targetDeskId ? ` → ${action.targetDeskId}` : ''}`
}

function NodeGraphEditor({
  nodes,
  connections,
  desksByCode,
  agentsById,
  compact,
  onSelectDesk,
  onCreateNode,
  onUpdateNode,
  onDeleteNode,
  onConnectNodes,
  onDeleteConnection,
  onSendSampleWebhook,
}: {
  nodes: OfficeWorkflowNode[]
  connections: OfficeNodeConnection[]
  desksByCode: Map<string, OfficeDesk>
  agentsById: Map<string, AIEmployee>
  compact: boolean
  onSelectDesk: (deskId: string) => void
  onCreateNode?: (input: { type: WorkflowNodeType; label?: string; deskCode?: string; config?: unknown }) => Promise<boolean>
  onUpdateNode?: (nodeId: string, patch: { label?: string; deskCode?: string | null; config?: unknown }) => Promise<boolean>
  onDeleteNode?: (nodeId: string) => Promise<boolean>
  onConnectNodes?: (sourceNodeId: string, targetNodeId: string, label?: string, condition?: string, handoffNote?: string) => Promise<boolean>
  onDeleteConnection?: (connectionId: string) => Promise<boolean>
  onSendSampleWebhook?: () => Promise<boolean>
}) {
  const [configNodeId, setConfigNodeId] = useState<string | null>(null)
  const [addType, setAddType] = useState<WorkflowNodeType>('agent')
  const [addLabel, setAddLabel] = useState('')
  const [addDeskCode, setAddDeskCode] = useState('DESK-01')
  const [connectSource, setConnectSource] = useState('')
  const [connectTarget, setConnectTarget] = useState('')
  const [connectCondition, setConnectCondition] = useState('')
  const [connectHandoff, setConnectHandoff] = useState('')
  const [sampleSending, setSampleSending] = useState(false)
  const [error, setError] = useState('')

  const editingNode = configNodeId ? nodes.find(node => node.id === configNodeId) ?? null : null
  const nodesById = new Map(nodes.map(node => [node.id, node]))

  const guard = async (action: () => Promise<boolean>) => {
    setError('')
    const done = await action()
    if (!done) setError('The graph change failed — check the node config and try again.')
  }

  const fireSample = async () => {
    if (!onSendSampleWebhook) return
    setSampleSending(true)
    setError('')
    const done = await onSendSampleWebhook()
    setSampleSending(false)
    if (!done) setError('The sample webhook was not accepted — the office may be paused or a desk may be an open seat.')
  }

  return (
    <Card className="border-slate-200" data-testid="office-node-graph">
      <CardContent className="space-y-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm font-semibold text-slate-800">Execution graph</p>
            <p className="text-xs text-slate-500">Typed nodes bound to pre-built desks, connected with directed edges. Runs walk this graph; a human_approval action pauses at DESK-05.</p>
          </div>
          <Button size="sm" variant="outline" onClick={() => void fireSample()} disabled={sampleSending || !onSendSampleWebhook}>
            {sampleSending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            Send Sample Webhook
          </Button>
        </div>
        {error && <p className="text-xs text-red-600" role="alert">{error}</p>}

        {/* Nodes */}
        <div className={cn('grid gap-2', compact ? 'sm:grid-cols-2' : 'sm:grid-cols-2 xl:grid-cols-3')}>
          {nodes.map(node => {
            const meta = NODE_TYPE_META[node.type]
            const Icon = meta.icon
            const desk = node.deskId ? desksByCode.get(node.deskId) : undefined
            const seated = desk?.assignedAgentId ? agentsById.get(desk.assignedAgentId) ?? null : null
            const isTrigger = node.type === 'trigger_webhook'
            return (
              <div key={node.id} className="rounded-lg border border-slate-200 bg-white p-3" data-testid={`graph-node-${node.type}`}>
                <div className="flex items-center gap-2">
                  <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-md', meta.className)}>
                    <Icon className="h-3.5 w-3.5" />
                  </span>
                  <p className="min-w-0 flex-1 truncate text-sm font-medium text-slate-800">{node.label || meta.label}</p>
                  <button
                    type="button"
                    className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    aria-label={`Configure ${node.label || meta.label}`}
                    onClick={() => setConfigNodeId(node.id)}
                  >
                    <Cog className="h-3.5 w-3.5" />
                  </button>
                  {onDeleteNode && !isTrigger && (
                    <button
                      type="button"
                      className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      aria-label={`Delete ${node.label || meta.label}`}
                      onClick={() => void guard(() => onDeleteNode(node.id))}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <p className="mt-1.5 truncate font-mono text-[11px] text-slate-500">{nodeConfigSummary(node)}</p>
                {needsApp(node) && (
                  <p className="mt-1.5 flex items-center gap-1 text-[11px] font-medium text-amber-800" data-testid="node-needs-app">
                    <AlertTriangle className="h-3 w-3 shrink-0" /> No app chosen yet. A run stops at this step and sends nothing.
                  </p>
                )}
                {node.type === 'agent' && node.deskId && (
                  <div className="mt-1.5">
                    {desk && seated ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-medium text-violet-700">
                        <Check className="h-3 w-3" />
                        {desk.deskCode} · {seated.name}
                      </span>
                    ) : desk ? (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 hover:bg-amber-100"
                        onClick={() => { onSelectDesk(desk.id) }}
                      >
                        <AlertTriangle className="h-3 w-3" />
                        {desk.deskCode} is an OPEN_SEAT — assign an agent
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-700">
                        <AlertTriangle className="h-3 w-3" />
                        {node.deskId} is not on the floor
                      </span>
                    )}
                  </div>
                )}
              </div>
            )
          })}
          {nodes.length === 0 && (
            <p className="col-span-full rounded-lg border border-dashed border-slate-300 p-4 text-center text-xs text-slate-500">
              No graph nodes yet. The default office pipeline seeds automatically on first load — or add a node below.
            </p>
          )}
        </div>

        <Separator />

        {/* Directed connections */}
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-slate-600">Connections (source → target)</p>
          {connections.map(connection => {
            const source = nodesById.get(connection.sourceNodeId)
            const target = nodesById.get(connection.targetNodeId)
            return (
              <div key={connection.id} className="flex items-center gap-2 rounded-md border border-slate-100 bg-slate-50/60 px-2.5 py-1.5">
                <span className="min-w-0 flex-1 truncate text-xs text-slate-700">
                  {source?.label || 'node'} <ArrowRight className="inline h-3 w-3 text-violet-500" /> {target?.label || 'node'}
                  {connection.condition ? <span className="ml-2 rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] text-amber-700">only when {connection.condition}</span> : null}
                  {connection.handoffNote ? <span className="ml-2 rounded bg-violet-50 px-1.5 py-0.5 text-[10px] text-violet-700" title={connection.handoffNote}>hand-off: {connection.handoffNote.length > 60 ? `${connection.handoffNote.slice(0, 60)}…` : connection.handoffNote}</span> : null}
                </span>
                {onDeleteConnection && (
                  <button
                    type="button"
                    className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                    aria-label="Delete connection"
                    onClick={() => void guard(() => onDeleteConnection(connection.id))}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )
          })}
          {connections.length === 0 && <p className="text-xs text-slate-400">No connections yet — the packet cannot leave the trigger until nodes are linked.</p>}
          {onConnectNodes && nodes.length >= 2 && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Select value={connectSource} onValueChange={setConnectSource}>
                <SelectTrigger className="h-8 w-[220px]" aria-label="Connection source"><SelectValue placeholder="From node" /></SelectTrigger>
                <SelectContent>
                  {nodes.map(node => <SelectItem key={node.id} value={node.id}>{node.label}</SelectItem>)}
                </SelectContent>
              </Select>
              <ArrowRight className="h-4 w-4 text-slate-400" />
              <Select value={connectTarget} onValueChange={setConnectTarget}>
                <SelectTrigger className="h-8 w-[220px]" aria-label="Connection target"><SelectValue placeholder="To node" /></SelectTrigger>
                <SelectContent>
                  {nodes.map(node => <SelectItem key={node.id} value={node.id}>{node.label}</SelectItem>)}
                </SelectContent>
              </Select>
              <input
                value={connectCondition}
                onChange={event => setConnectCondition(event.target.value)}
                maxLength={300}
                aria-label="Only follow this connection when"
                placeholder={'Only when… e.g. $.trigger.lead.seats > 10 (or: else)'}
                className="h-8 min-w-[220px] flex-1 rounded-md border border-slate-200 px-2 font-mono text-xs"
              />
              <input
                value={connectHandoff}
                onChange={event => setConnectHandoff(event.target.value)}
                maxLength={500}
                aria-label="Hand-off note for the next desk"
                placeholder="Hand-off note to the next desk (optional): it gets this note and only this desk's answer"
                className="h-8 min-w-[220px] flex-1 basis-full rounded-md border border-slate-200 px-2 text-xs"
              />
              <Button
                size="sm"
                variant="outline"
                disabled={!connectSource || !connectTarget || connectSource === connectTarget}
                onClick={() => void guard(async () => {
                  const done = await onConnectNodes(connectSource, connectTarget, undefined, connectCondition.trim() || undefined, connectHandoff.trim() || undefined)
                  if (done) { setConnectSource(''); setConnectTarget(''); setConnectCondition(''); setConnectHandoff('') }
                  return done
                })}
              >
                Connect
              </Button>
            </div>
          )}
        </div>

        {/* Add node */}
        {onCreateNode && (
          <div className="flex flex-wrap items-end gap-2 rounded-md border border-dashed border-slate-200 bg-slate-50/40 p-3">
            <div className="grid gap-1">
              <Label className="text-[11px] text-slate-500">Node type</Label>
              <Select value={addType} onValueChange={value => setAddType(value as WorkflowNodeType)}>
                <SelectTrigger className="h-8 w-[170px]" aria-label="New node type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="trigger_schedule">Schedule trigger</SelectItem>
                  <SelectItem value="trigger_event">App event trigger</SelectItem>
                  <SelectItem value="agent">Agent (desk)</SelectItem>
                  <SelectItem value="http">HTTP request</SelectItem>
                  <SelectItem value="action">Action</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1">
              <Label className="text-[11px] text-slate-500">Label</Label>
              <Input value={addLabel} onChange={e => setAddLabel(e.target.value)} placeholder="Optional label" className="h-8 w-[200px]" />
            </div>
            {addType === 'agent' && (
              <div className="grid gap-1">
                <Label className="text-[11px] text-slate-500">Desk</Label>
                <Select value={addDeskCode} onValueChange={setAddDeskCode}>
                  <SelectTrigger className="h-8 w-[150px]" aria-label="Node desk"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {[...desksByCode.values()].filter(desk => desk.autonomyTier !== 'HUMAN_AUTHORITY').map(desk => (
                      <SelectItem key={desk.id} value={desk.deskCode}>{desk.deskCode} · {desk.roleTitle}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <Button size="sm" variant="outline" onClick={() => void guard(async () => {
              const done = await onCreateNode({
                type: addType,
                label: addLabel.trim() || undefined,
                deskCode: addType === 'agent' ? addDeskCode : undefined,
                config: addType === 'agent'
                  ? { deskId: addDeskCode, agentId: null, useSharedMemory: true, maxTurns: 3 }
                  : addType === 'trigger_schedule'
                    ? { cron: '0 9 * * 1-5', timezone: 'Africa/Lagos' }
                  : addType === 'trigger_event'
                    ? { ...EMPTY_EVENT }
                  : addType === 'http'
                    ? { method: 'POST', url: '', headers: {}, timeoutMs: 10000, maxRetries: 2 }
                    : { actionKind: 'update_record', targetDeskId: 'DESK-04', payloadMapping: {} },
              })
              if (done) setAddLabel('')
              return done
            })}>
              <Plus className="h-3.5 w-3.5" />
              Add node
            </Button>
          </div>
        )}

        {/* Config dialog */}
        <NodeConfigDialog
          node={editingNode}
          desksByCode={desksByCode}
          open={Boolean(editingNode)}
          onOpenChange={open => { if (!open) setConfigNodeId(null) }}
          onSave={async patch => {
            if (!onUpdateNode || !editingNode) return false
            return onUpdateNode(editingNode.id, patch)
          }}
        />
      </CardContent>
    </Card>
  )
}

function NodeConfigDialog({
  node,
  desksByCode,
  open,
  onOpenChange,
  onSave,
}: {
  node: OfficeWorkflowNode | null
  desksByCode: Map<string, OfficeDesk>
  open: boolean
  onOpenChange: (open: boolean) => void
  onSave: (patch: { label?: string; config?: unknown }) => Promise<boolean>
}) {
  const [label, setLabel] = useState('')
  const [deskId, setDeskId] = useState('DESK-01')
  const [maxTurns, setMaxTurns] = useState('3')
  const [method, setMethod] = useState<HttpNodeConfig['method']>('POST')
  const [url, setUrl] = useState('')
  const [headers, setHeaders] = useState('{}')
  const [timeoutMs, setTimeoutMs] = useState('10000')
  const [maxRetries, setMaxRetries] = useState('2')
  const [endpointPath, setEndpointPath] = useState('/api/webhooks/office/intake')
  const [secretHeader, setSecretHeader] = useState('')
  const [cron, setCron] = useState('0 9 * * 1-5')
  const [timezone, setTimezone] = useState('UTC')
  const [actionKind, setActionKind] = useState<ActionNodeConfig['actionKind']>('send_message')
  const [targetDeskId, setTargetDeskId] = useState('DESK-04')
  const [payloadMapping, setPayloadMapping] = useState('{}')
  const [app, setApp] = useState<AppActionConfig>(EMPTY_APP)
  const [eventConfig, setEventConfig] = useState<TriggerEventConfig>(EMPTY_EVENT)
  const [onError, setOnError] = useState<DeskFailurePolicy>('stop')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [initializedFor, setInitializedFor] = useState<string | null>(null)

  // Re-seed the form when a different node is opened.
  if (node && open && initializedFor !== node.id) {
    setInitializedFor(node.id)
    setLabel(node.label)
    setError('')
    const config = node.config as unknown as Record<string, unknown>
    setOnError(config.onError === 'continue' || config.onError === 'human' ? config.onError : 'stop')
    if (node.type === 'agent') {
      setDeskId(String(config.deskId || 'DESK-01'))
      setMaxTurns(String(config.maxTurns ?? 3))
    } else if (node.type === 'http') {
      setMethod((String(config.method || 'POST')) as HttpNodeConfig['method'])
      setUrl(String(config.url || ''))
      setHeaders(JSON.stringify(config.headers ?? {}, null, 0))
      setTimeoutMs(String(config.timeoutMs ?? 10000))
      setMaxRetries(String(config.maxRetries ?? 2))
    } else if (node.type === 'trigger_event') {
      setEventConfig({ ...EMPTY_EVENT, ...(config as unknown as Partial<TriggerEventConfig>), config: ((config.config as Record<string, unknown> | undefined) ?? {}) })
    } else if (node.type === 'trigger_schedule') {
      setCron(String(config.cron || '0 9 * * 1-5'))
      setTimezone(String(config.timezone || 'UTC'))
    } else if (node.type === 'trigger_webhook') {
      setEndpointPath(String(config.endpointPath || '/api/webhooks/office/intake'))
      setSecretHeader(String(config.secretHeader || ''))
    } else {
      setActionKind((String(config.actionKind || 'send_message')) as ActionNodeConfig['actionKind'])
      setTargetDeskId(String(config.targetDeskId || 'DESK-04'))
      setPayloadMapping(JSON.stringify(config.payloadMapping ?? {}, null, 0))
      setApp((config.app as AppActionConfig | undefined) ?? EMPTY_APP)
    }
  }
  if (!node) return null

  const parseJson = (raw: string, fallback: Record<string, string>): Record<string, string> | null => {
    if (!raw.trim()) return fallback
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
      return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).map(([key, value]) => [key, String(value)]))
    } catch {
      return null
    }
  }

  const submit = async () => {
    if (!node) return
    setSaving(true)
    setError('')
    let config: unknown = node.config
    if (node.type === 'agent') {
      const turns = Math.round(Number(maxTurns))
      config = { deskId, agentId: null, useSharedMemory: true, maxTurns: Number.isFinite(turns) ? Math.min(Math.max(turns, 1), 25) : 3, onError } satisfies AgentNodeConfig
    } else if (node.type === 'http') {
      const parsedHeaders = parseJson(headers, {})
      if (!parsedHeaders) { setSaving(false); setError('Headers must be a JSON object, e.g. {"x-api-key":"..."}.'); return }
      const timeout = Math.round(Number(timeoutMs))
      const retries = Math.round(Number(maxRetries))
      config = {
        method,
        url: url.trim(),
        headers: parsedHeaders,
        timeoutMs: Number.isFinite(timeout) ? Math.min(Math.max(timeout, 1000), 60000) : 10000,
        maxRetries: Number.isFinite(retries) ? Math.min(Math.max(retries, 0), 5) : 2,
        onError,
      } satisfies HttpNodeConfig
    } else if (node.type === 'trigger_event') {
      config = eventConfig
    } else if (node.type === 'trigger_schedule') {
      if (!validateCron(cron.trim())) { setSaving(false); setError('Enter a valid 5-field cron expression, e.g. 0 9 * * 1-5 (minute hour day month weekday).'); return }
      try { new Intl.DateTimeFormat('en-US', { timeZone: timezone.trim() || 'UTC' }) } catch { setSaving(false); setError('That time zone is not recognised. Use a name like Africa/Lagos or UTC.'); return }
      config = { cron: cron.trim().replace(/\s+/g, ' '), timezone: timezone.trim() || 'UTC' } satisfies TriggerScheduleConfig
    } else if (node.type === 'trigger_webhook') {
      config = { endpointPath: endpointPath.trim() || '/api/webhooks/office/intake', method: 'POST', secretHeader: secretHeader.trim() || undefined, samplePayload: (node.config as TriggerWebhookConfig).samplePayload } satisfies TriggerWebhookConfig
    } else {
      const parsedMapping = parseJson(payloadMapping, {})
      if (!parsedMapping) { setSaving(false); setError('Payload mapping must be a JSON object, e.g. {"subject":"subject"}.'); return }
      const needsApp = actionKind === 'send_message' || actionKind === 'update_record' || actionKind === 'app_action'
      config = { actionKind, targetDeskId: targetDeskId || undefined, payloadMapping: parsedMapping, app: needsApp && app.integration ? app : undefined, onError } satisfies ActionNodeConfig
    }
    const done = await onSave({ label: label.trim() || undefined, config })
    setSaving(false)
    if (done) onOpenChange(false)
    else setError('The node could not be saved — check the values and try again.')
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="node-config-dialog">
        <DialogHeader>
          <DialogTitle>Configure {NODE_TYPE_META[node.type].label}</DialogTitle>
          <DialogDescription>Changes persist immediately and apply to the next run.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid gap-1">
            <Label htmlFor="node-label">Label</Label>
            <Input id="node-label" value={label} onChange={e => setLabel(e.target.value)} />
          </div>
          {node.type === 'agent' && (
            <>
              <div className="grid gap-1">
                <Label htmlFor="node-desk">Bound desk</Label>
                <Select value={deskId} onValueChange={setDeskId}>
                  <SelectTrigger id="node-desk" aria-label="Bound desk"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {[...desksByCode.values()].filter(desk => desk.autonomyTier !== 'HUMAN_AUTHORITY').map(desk => (
                      <SelectItem key={desk.id} value={desk.deskCode}>{desk.deskCode} · {desk.roleTitle}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1">
                <Label htmlFor="node-max-turns">Max turns</Label>
                <Input id="node-max-turns" type="number" min={1} max={25} value={maxTurns} onChange={e => setMaxTurns(e.target.value)} />
              </div>
            </>
          )}
          {node.type === 'http' && (
            <>
              <div className="grid gap-1 sm:grid-cols-[110px_1fr]">
                <div className="grid gap-1">
                  <Label htmlFor="node-method">Method</Label>
                  <Select value={method} onValueChange={value => setMethod(value as HttpNodeConfig['method'])}>
                    <SelectTrigger id="node-method" aria-label="HTTP method"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map(verb => <SelectItem key={verb} value={verb}>{verb}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="node-url">URL</Label>
                  <Input id="node-url" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://api.example.com/endpoint (empty = step is skipped)" />
                </div>
              </div>
              <div className="grid gap-1">
                <Label htmlFor="node-headers">Headers (JSON)</Label>
                <Textarea id="node-headers" value={headers} onChange={e => setHeaders(e.target.value)} rows={2} className="font-mono text-xs" />
              </div>
              <div className="grid gap-1 sm:grid-cols-2">
                <div className="grid gap-1">
                  <Label htmlFor="node-timeout">Timeout (ms)</Label>
                  <Input id="node-timeout" type="number" min={1000} max={60000} value={timeoutMs} onChange={e => setTimeoutMs(e.target.value)} />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="node-retries">Max retries</Label>
                    <Input id="node-retries" type="number" min={0} max={5} value={maxRetries} onChange={e => setMaxRetries(e.target.value)} />
                </div>
              </div>
            </>
          )}
          {node.type === 'trigger_event' && <EventTriggerFields value={eventConfig} onChange={setEventConfig} />}
          {node.type === 'trigger_schedule' && (
            <>
              <div className="grid gap-1">
                <Label htmlFor="node-cron">Cron schedule</Label>
                <Input id="node-cron" value={cron} onChange={e => setCron(e.target.value)} className="font-mono text-xs" />
                <p className="text-[11px] text-slate-400">minute hour day month weekday. "0 9 * * 1-5" runs at 09:00 Monday to Friday. A missed time is not replayed; the next one runs.</p>
              </div>
              <div className="grid gap-1">
                <Label htmlFor="node-tz">Time zone</Label>
                <Input id="node-tz" value={timezone} onChange={e => setTimezone(e.target.value)} placeholder="Africa/Lagos" className="font-mono text-xs" />
              </div>
            </>
          )}
          {node.type === 'trigger_webhook' && (
            <>
              <div className="grid gap-1">
                <Label htmlFor="node-endpoint">Endpoint path</Label>
                <Input id="node-endpoint" value={endpointPath} onChange={e => setEndpointPath(e.target.value)} className="font-mono text-xs" />
                <p className="text-[11px] text-slate-400">This is your office's private address: POST requests sent here start a run in your office only. Keep it private, and add a secret header below for extra safety.</p>
              </div>
              <div className="grid gap-1">
                <Label htmlFor="node-secret">Secret header (optional)</Label>
                <Input id="node-secret" value={secretHeader} onChange={e => setSecretHeader(e.target.value)} placeholder="x-office-secret: whsec_…" className="font-mono text-xs" />
                <p className="text-[11px] text-slate-400">Format "Name: Value" — incoming requests must send a matching header.</p>
              </div>
            </>
          )}
          {node.type === 'action' && (
            <>
              <div className="grid gap-1 sm:grid-cols-2">
                <div className="grid min-w-0 gap-1">
                  <Label htmlFor="node-action-kind">Action kind</Label>
                  <Select value={actionKind} onValueChange={value => setActionKind(value as ActionNodeConfig['actionKind'])}>
                    <SelectTrigger id="node-action-kind" aria-label="Action kind" className="w-full min-w-0 [&>span]:truncate"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="human_approval">human_approval (pause at DESK-05)</SelectItem>
                      <SelectItem value="app_action">app_action (run any connected app)</SelectItem>
                      <SelectItem value="send_message">send_message (through a connected app)</SelectItem>
                      <SelectItem value="update_record">update_record (in a connected app)</SelectItem>
                      <SelectItem value="transform_data">transform_data</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid min-w-0 gap-1">
                  <Label htmlFor="node-target-desk">Target desk</Label>
                  <Select value={targetDeskId} onValueChange={setTargetDeskId}>
                    <SelectTrigger id="node-target-desk" aria-label="Target desk" className="w-full min-w-0 [&>span]:truncate"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {[...desksByCode.values()].map(desk => (
                        <SelectItem key={desk.id} value={desk.deskCode}>{desk.deskCode} · {desk.roleTitle}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {(actionKind === 'send_message' || actionKind === 'update_record' || actionKind === 'app_action') && <AppStepFields value={app} onChange={setApp} />}
              <div className="grid gap-1">
                <Label htmlFor="node-mapping">Payload mapping (JSON)</Label>
                <Textarea id="node-mapping" value={payloadMapping} onChange={e => setPayloadMapping(e.target.value)} rows={2} className="font-mono text-xs" />
              </div>
            </>
          )}
          {(node.type === 'agent' || node.type === 'http' || node.type === 'action') && (
            <div className="grid gap-1">
              <Label htmlFor="node-on-error">If this step fails</Label>
              <Select value={onError} onValueChange={value => setOnError(value as DeskFailurePolicy)}>
                <SelectTrigger id="node-on-error" aria-label="If this step fails"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="stop">Stop the run</SelectItem>
                  <SelectItem value="continue">Carry on without it</SelectItem>
                  <SelectItem value="human">Ask a person (approve = try again)</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-[11px] text-slate-400">
                {onError === 'continue' ? 'The run goes on; later steps see {failed: true, error} where this step\u0027s output would be.'
                  : onError === 'human' ? 'The run waits at an approval. Approve to run this step again, reject to stop the run.'
                  : 'The run is marked failed with the reason.'}
              </p>
            </div>
          )}
          {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => void submit()} disabled={saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
            Save node
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
