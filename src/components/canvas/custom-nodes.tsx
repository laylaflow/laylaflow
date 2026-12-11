'use client'

import { isStepDisabled } from '@/lib/disabled-steps'
import { stepLogo } from '@/lib/app-logos'
import { Fragment, memo, useState } from 'react'
import { Handle, Position, useNodeConnections, type NodeProps } from '@xyflow/react'
import { type NodeType } from '@/lib/types'
import { getNodeTypeConfig } from '@/lib/node-config'
import { isTriggerNodeType } from '@/lib/canvas-graph'
import { nodeAccentColor } from '@/lib/connector-style'
import { foldAttachments, normalizeMemoryRecall, normalizeToolBinding, portsFor, readAttachments, readToolIntegration, SUB_NODE_SOURCE_HANDLE, type AttachmentPort } from '@/lib/sub-nodes'
import { useAppStore } from '@/lib/store'
import { useMemo } from 'react'
import {
  Zap,
  ArrowRight,
  GitBranch,
  Brain,
  Wrench,
  Wand2,
  Code,
  Repeat,
  Timer,
  Merge,
  Hourglass,
  Plug,
  Webhook,
  Clock,
  Play,
  Globe,
  Mail,
  MessageSquare,
  Database,
  FileEdit,
  Bot,
  Sparkles,
  Search,
  Braces,
  Puzzle,
  Table2,
  GitPullRequest,
  CalendarPlus,
  LifeBuoy,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Plus, Pin } from 'lucide-react'
import { AiCostBadge } from './ai-cost-badge'
import { ExecutionStatusBadge } from './execution-status-badge'

type CustomNodeData = {
  label?: string
  [key: string]: unknown
}

const ICON_MAP: Record<string, React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = {
  Zap,
  Webhook,
  Clock,
  Play,
  ArrowRight,
  Globe,
  Mail,
  MessageSquare,
  Database,
  FileEdit,
  Brain,
  Wrench,
  Bot,
  Sparkles,
  Search,
  GitBranch,
  Repeat,
  Merge,
  Timer,
  Wand2,
  Code,
  Braces,
  Hourglass,
  Plug,
  Table2,
  GitPullRequest,
  CalendarPlus,
  LifeBuoy,
  Variable: Puzzle,
}

function NodeIcon({ name, className, style }: { name: string; className: string; style?: React.CSSProperties }) {
  const Comp = ICON_MAP[name] || Puzzle
  return <Comp className={className} style={style} />
}

function getNodeIconName(nodeType: string, iconHint?: string): string {
  switch (nodeType) {
    case 'trigger': return 'Zap'
    case 'webhook_trigger': return 'Webhook'
    case 'manual_trigger': return 'Play'
    case 'http_request': return 'Globe'
    case 'gmail_send': return 'Mail'
    case 'slack_message': return 'MessageSquare'
    case 'whatsapp_message': return 'MessageSquare'
    case 'integration_action': return 'Puzzle'
    case 'openai_completion': return 'Brain'
    case 'rag_query': return 'Search'
    case 'format_social': return 'Sparkles'
    case 'set_variable': return 'Variable'
    case 'action': return 'ArrowRight'
    case 'condition': return 'GitBranch'
    case 'ai_agent': return 'Brain'
    case 'transform': return 'Wand2'
    case 'code': return 'Code'
    case 'javascript': return 'Braces'
    case 'loop': return 'Repeat'
    case 'wait': return 'Timer'
    case 'merge': return 'Merge'
    case 'router': return 'GitBranch'
    case 'iterator': return 'Repeat'
    case 'aggregator': return 'Merge'
    case 'formula': return 'Braces'
    case 'mapper': return 'Wand2'
    case 'human_approval': return 'Hourglass'
    case 'manual_handoff': return 'Smartphone'
    case 'custom_connector': return 'Puzzle'
    case 'mcp_tool': return 'Plug'
    case 'spreadsheet': return 'Table2'
    case 'github': return 'GitPullRequest'
    case 'calendar_event': return 'CalendarPlus'
    case 'zendesk_ticket': return 'LifeBuoy'
    case 'freshdesk_ticket': return 'LifeBuoy'
    case 'helpscout_conversation': return 'LifeBuoy'
    case 'sub_workflow': return 'Puzzle'
    case 'delay': return 'Hourglass'
    default: return iconHint || 'Puzzle'
  }
}

function getNodePreview(nodeType: string, data: CustomNodeData): string {
  switch (nodeType) {
    case 'trigger':
    case 'webhook_trigger':
    case 'manual_trigger':
    case 'schedule_trigger':
    case 'event_trigger': {
      const method = (data.method as string) || ''
      const path = (data.path as string) || ''
      const cron = (data.cron as string) || ''
      if (nodeType === 'schedule_trigger') return cron ? `Cron: ${cron}` : 'No cron set'
      if (nodeType === 'event_trigger') {
        const integration = (data.integration as string) || ''
        const event = (data.event as string) || ''
        if (!integration) return 'No integration set'
        return `${integration} · ${event}`
      }
      if (path) return `${method} ${path}`
      if (cron) return `Cron: ${cron}`
      return nodeType === 'manual_trigger' ? 'Manual start' : 'Webhook endpoint'
    }
    case 'action':
    case 'http_request':
    case 'gmail_send':
    case 'slack_message':
    case 'whatsapp_message':
    case 'integration_action': {
      if (nodeType === 'gmail_send') return `To: ${String(data.to || 'recipient')}`
      if (nodeType === 'slack_message') return `#${String(data.channel || 'channel')}`
      if (nodeType === 'whatsapp_message') return `WA: ${String(data.to || 'recipient')}`
      if (nodeType === 'integration_action') return `${String(data.integration || 'app')} > ${String(data.operation || 'op')}`
      if (nodeType === 'http_request') return `${String(data.method || 'GET')} ${String(data.url || 'URL not set')}`
      const channel = (data.channel as string) || ''
      const query = (data.query as string) || ''
      const table = (data.table as string) || ''
      if (channel) return `#${channel}`
      if (query) return query.length > 30 ? query.slice(0, 30) + '…' : query
      if (table) return `Table: ${table}`
      return 'HTTP Request'
    }
    case 'condition': {
      const condition = (data.condition as string) || ''
      if (!condition) return 'No condition set'
      return condition.length > 35 ? condition.slice(0, 35) + '…' : condition
    }
    case 'ai_agent':
    case 'openai_completion':
    case 'rag_query':
    case 'format_social': {
      if (nodeType === 'rag_query') return String(data.query || 'Query not set')
      if (nodeType === 'format_social') return 'Format: ' + (Array.isArray(data.platforms) ? data.platforms.join(', ') : 'X, LinkedIn, Instagram')
      const model = (data.model as string) || ''
      return model || 'No model selected'
    }
    case 'transform':
    case 'set_variable': {
      const varName = (data.variableName as string) || ''
      const expr = (data.expression as string) || ''
      if (varName) return `Set: ${varName}`
      if (expr) return expr.length > 30 ? expr.slice(0, 30) + '…' : expr
      return 'Transform'
    }
    case 'code': {
      const lang = (data.language as string) || 'js'
      return lang.toUpperCase()
    }
    case 'loop': {
      const items = (data.items as string) || ''
      const conc = data.concurrency as number
      if (items) return `Over: ${items.length > 25 ? items.slice(0, 25) + '…' : items}`
      return conc > 1 ? `Concurrent (${conc})` : 'Sequential'
    }
    case 'wait':
    case 'delay': {
      const dur = data.duration ?? data.seconds
      const unit = (data.unit as string) || 'ms'
      if (nodeType === 'delay') return `${dur}s delay`
      return `${dur}${unit}`
    }
    case 'router': return (data.routes as string) ? `Routes: ${String(data.routes).slice(0, 24)}` : 'Multi-route'
    case 'iterator': return (data.items as string) ? `Items: ${String(data.items).slice(0, 24)}` : 'Iterate items'
    case 'aggregator': return `Group: ${String(data.groupBy || 'none')}`
    case 'formula': return String(data.expression || 'Formula')
    case 'mapper': return String(data.mapping || 'Field mapping')
    case 'human_approval': return String(data.approvers || 'Human approval')
    case 'manual_handoff': return String(data.action || 'Manual hand-off')
    case 'custom_connector': return String(data.operation || data.connectorKey || 'Custom connector')
    case 'mcp_tool': return String(data.operation || 'MCP tool')
    case 'spreadsheet': return data.operation === 'append_row' ? `Append to ${String(data.range || 'sheet').slice(0, 24)}` : `Read ${String(data.range || 'sheet').slice(0, 24)}`
    case 'github': return data.operation === 'comment_pr' ? `Comment on ${String(data.repository || 'PR').slice(0, 24)}` : `Read PR files ${String(data.repository || '').slice(0, 24)}`
    case 'calendar_event': return String(data.title || 'Create event').slice(0, 30)
    case 'zendesk_ticket': return `${({ read_ticket: 'Read', reply: 'Reply to', internal_note: 'Note on', update_ticket: 'Update' } as Record<string, string>)[String(data.operation || 'read_ticket')] || 'Ticket'} #${String(data.ticketId || '').slice(0, 16)}`
    case 'freshdesk_ticket': return `${({ read_ticket: 'Read', reply: 'Reply to', internal_note: 'Note on', update_ticket: 'Update' } as Record<string, string>)[String(data.operation || 'read_ticket')] || 'Ticket'} #${String(data.ticketId || '').slice(0, 16)}`
    case 'helpscout_conversation': return `${({ read_conversation: 'Read', reply: 'Reply to', internal_note: 'Note on', update_conversation: 'Update' } as Record<string, string>)[String(data.operation || 'read_conversation')] || 'Conversation'} #${String(data.conversationId || '').slice(0, 16)}`
    case 'sub_workflow': return String(data.workflowId || 'Select workflow')
    case 'merge': {
      const mode = (data.mode as string) || 'append'
      return `Mode: ${mode}`
    }
    default:
      return ''
  }
}

/** Connection port: large enough to grab, clear on hover, and coloured by the live connection check (see globals.css). */
const PORT_OUT = 'laylaflow-port laylaflow-port !h-2.5 !w-2.5 !rounded-[3px] !border-2 !border-slate-400 !bg-white hover:!scale-125 !cursor-crosshair transition-all'
const PORT_DECISION = 'laylaflow-port laylaflow-port !h-3 !w-3 !rounded-[3px] !border-2 !border-white !bg-white hover:!scale-125 !cursor-crosshair transition-all'
const PORT_IN = 'laylaflow-port laylaflow-port !h-2.5 !w-2.5 !rounded-[3px] !border-2 !border-slate-400 !bg-white hover:!scale-125 !cursor-crosshair transition-all'

/** Event the editor listens for: add a node after this output port. */
export const ADD_NEXT_EVENT = 'laylaflow:add-next'
/** `at` is where a dragged connection was let go, so the new step lands there instead of beside the source. */
export interface AddNextDetail { nodeId: string; handleId: string; at?: { x: number; y: number } }

/** Quick-add "+" on an output port that has nothing connected yet. */
function AddNextButton({ nodeId, handleId, top, far, placement = 'right', offsetX }: { nodeId: string; handleId: string; top?: string; far?: boolean; placement?: 'right' | 'top' | 'bottom'; offsetX?: string }) {
  const connections = useNodeConnections({ id: nodeId, handleType: 'source', handleId })
  if (connections.length > 0) return null
  const vertical = placement !== 'right'
  const position = placement === 'bottom'
    ? { className: 'left-1/2 -translate-x-1/2', style: { top: 'calc(100% + 2.5rem)' } }
    : placement === 'top'
      ? { className: 'left-1/2 -translate-x-1/2', style: { top: '-2.5rem' } }
      : { className: cn('-translate-y-1/2', far ? 'left-[calc(100%+1.25rem)]' : 'left-[calc(100%+0.5rem)]'), style: { top: top ?? '50%', ...(offsetX ? { left: offsetX } : {}) } }
  return (
    <div className={cn('nodrag nopan absolute z-10 flex items-center', position.className)} style={position.style}>
      {!vertical && <span aria-hidden className="h-0 w-4 border-t border-dashed border-slate-300" />}
      <button
        type="button"
        aria-label="Add the next step"
        title="Add the next step"
        data-testid="add-next"
        onClick={event => {
          event.stopPropagation()
          window.dispatchEvent(new CustomEvent<AddNextDetail>(ADD_NEXT_EVENT, { detail: { nodeId, handleId } }))
        }}
        className="flex h-5 w-5 items-center justify-center rounded-full border border-slate-300 bg-white text-slate-400 shadow-sm transition-colors hover:border-emerald-500 hover:bg-emerald-500 hover:text-white"
      >
        <Plus className="h-3 w-3" />
      </button>
    </div>
  )
}

/** Event the editor listens for: add a sub-node (for example a Chat Model) and plug it into this port. */
export const ADD_SUBNODE_EVENT = 'laylaflow:add-subnode'
export interface AddSubNodeDetail { nodeId: string; handle: string }

/**
 * One plug-in port under a step: a diamond, its name, and a "+" while nothing is plugged in. A name ending in * means
 * the port is empty (the step then uses the model typed into the step itself).
 */
function SubNodePort({ nodeId, port, left }: { nodeId: string; port: AttachmentPort; left: string }) {
  const connections = useNodeConnections({ id: nodeId, handleType: 'target', handleId: port.handle })
  const plugged = connections.length >= port.max
  const any = connections.length > 0
  return (
    <>
      <Handle
        type="target"
        position={Position.Bottom}
        id={port.handle}
        style={{ left }}
        data-testid={`port-${port.handle}`}
        className="laylaflow-port laylaflow-port !h-2.5 !w-2.5 !rotate-45 !rounded-[2px] !border-2 !border-violet-400 !bg-white hover:!border-emerald-500 hover:!bg-emerald-50 !cursor-crosshair transition-all"
      />
      <div className="pointer-events-none absolute text-[9px] font-medium text-slate-400" style={{ left, top: 'calc(100% + 8px)', transform: 'translateX(-50%)' }} data-testid={`port-label-${port.handle}`}>
        {port.label}{any ? '' : ' *'}
      </div>
      {!plugged && (
        <div className="nodrag nopan absolute z-10 -translate-x-1/2" style={{ left, top: 'calc(100% + 24px)' }}>
          <button
            type="button"
            aria-label={`Add a ${port.label}`}
            title={`Add a ${port.label}`}
            data-testid="add-subnode"
            data-port={port.handle}
            onClick={event => { event.stopPropagation(); window.dispatchEvent(new CustomEvent<AddSubNodeDetail>(ADD_SUBNODE_EVENT, { detail: { nodeId, handle: port.handle } })) }}
            className="flex h-5 w-5 items-center justify-center rounded-full border border-violet-300 bg-white text-violet-400 shadow-sm transition-colors hover:border-emerald-500 hover:bg-emerald-500 hover:text-white"
          >
            <Plus className="h-3 w-3" />
          </button>
        </div>
      )}
    </>
  )
}

function SubNodePorts({ nodeId, type }: { nodeId: string; type: string }) {
  const ports = portsFor(type)
  return <>{ports.map((port, index) => <SubNodePort key={port.handle} nodeId={nodeId} port={port} left={`${ports.length > 2 ? 14 + index * (72 / (ports.length - 1)) : ((index + 1) / (ports.length + 1)) * 100}%`} />)}</>
}

/** A sub-node: a small round node that hangs below the step it plugs into. */
const ChatModelNode = memo(({ data, selected }: NodeProps) => {
  const provider = String(data.provider || 'openai')
  const model = String(data.model || '')
  return (
    <div className="relative flex w-[110px] flex-col items-center" data-testid="chat-model-node">
      <Handle type="source" position={Position.Top} id={SUB_NODE_SOURCE_HANDLE} className="laylaflow-port laylaflow-port !h-2.5 !w-2.5 !rotate-45 !rounded-[2px] !border-2 !border-violet-400 !bg-white !cursor-crosshair" />
      <div className={cn('flex h-14 w-14 items-center justify-center rounded-full border border-slate-200 bg-white shadow-sm transition-shadow hover:shadow-md', selected && 'ring-2 ring-blue-400 shadow-md')}>
        <Brain className="h-6 w-6 text-violet-600" />
      </div>
      <span className="mt-1.5 max-w-full truncate text-[11px] font-medium text-slate-800">{String(data.label || 'Chat Model')}</span>
      <span className="max-w-full truncate text-[9px] text-slate-500">{provider}{model ? ` · ${model}` : ''}</span>
    </div>
  )
})
ChatModelNode.displayName = 'ChatModelNode'

const MEMORY_SCOPE_TEXT: Record<string, string> = { both: 'org + project notes', org: 'org notes', project: 'project notes' }
const MemoryNode = memo(({ data, selected }: NodeProps) => {
  const settings = normalizeMemoryRecall(data)
  return (
    <div className="relative flex w-[110px] flex-col items-center" data-testid="memory-node">
      <Handle type="source" position={Position.Top} id={SUB_NODE_SOURCE_HANDLE} className="laylaflow-port laylaflow-port !h-2.5 !w-2.5 !rotate-45 !rounded-[2px] !border-2 !border-sky-400 !bg-white !cursor-crosshair" />
      <div className={cn('flex h-14 w-14 items-center justify-center rounded-full border border-slate-200 bg-white shadow-sm transition-shadow hover:shadow-md', selected && 'ring-2 ring-blue-400 shadow-md')}>
        <Database className="h-6 w-6 text-sky-500" />
      </div>
      <span className="mt-1.5 max-w-full truncate text-[11px] font-medium text-slate-800">{String(data.label || 'Memory')}</span>
      <span className="max-w-full truncate text-[9px] text-slate-500">{MEMORY_SCOPE_TEXT[settings.scopes]} · up to {settings.limit}</span>
    </div>
  )
})
MemoryNode.displayName = 'MemoryNode'

const ToolNode = memo(({ data, selected }: NodeProps) => {
  const binding = normalizeToolBinding(data)
  const credentials = useAppStore(state => state.credentials)
  const credential = binding ? credentials.find(item => item.id === binding.credentialId) : undefined
  return (
    <div className="relative flex w-[110px] flex-col items-center" data-testid="tool-node">
      <Handle type="source" position={Position.Top} id={SUB_NODE_SOURCE_HANDLE} className="laylaflow-port laylaflow-port !h-2.5 !w-2.5 !rotate-45 !rounded-[2px] !border-2 !border-amber-400 !bg-white !cursor-crosshair" />
      <div className={cn('flex h-14 w-14 items-center justify-center rounded-full border border-slate-200 bg-white shadow-sm transition-shadow hover:shadow-md', selected && 'ring-2 ring-blue-400 shadow-md')}>
        <Wrench className="h-6 w-6 text-amber-500" />
      </div>
      <span className="mt-1.5 max-w-full truncate text-[11px] font-medium text-slate-800">{String(data.label || 'Tool')}</span>
      <span className="max-w-full truncate text-[9px] text-slate-500" data-testid="tool-node-summary">{!binding ? (readToolIntegration(data) ? `connect ${readToolIntegration(data)}` : 'choose a credential') : `${credential ? credential.integrationId : 'app'} · ${binding.proposals ? 'read + propose' : 'read only'}`}</span>
    </div>
  )
})
ToolNode.displayName = 'ToolNode'

/** The step's leading tile: its app logo when it has one (falls back to the icon if the file fails), else the coloured icon. */
function StepTile({ logo, accent, iconName, large }: { logo: string | null; accent: string; iconName: string; large?: boolean }) {
  const [broken, setBroken] = useState(false)
  const size = large ? 'h-9 w-9' : 'h-7 w-7'
  if (logo && !broken) {
    return (
      <div className={cn('flex shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white p-1', size)}>
        <img src={logo} alt="" data-testid="step-logo" draggable={false} className="h-full w-full object-contain" onError={() => setBroken(true)} />
      </div>
    )
  }
  return (
    <div className={cn('flex shrink-0 items-center justify-center rounded-lg', size)} style={{ backgroundColor: `${accent}1F` }}>
      <NodeIcon name={iconName} className={large ? 'h-5 w-5' : 'h-3.5 w-3.5'} style={{ color: accent }} />
    </div>
  )
}

function BaseCustomNode({ data, selected, type, id }: NodeProps & { type: string }) {
  const config = getNodeTypeConfig(type)
  const color = config?.color || '#6b7280'
  const accent = nodeAccentColor(type)
  const label = (data.label as string) || config?.label || 'Unknown Node'
  const preview = getNodePreview(type, data as CustomNodeData)
  const iconName = getNodeIconName(type, config?.icon)
  const logo = stepLogo(type, data as Record<string, unknown>)

  const disabled = isStepDisabled({ type, data: data as Record<string, unknown> })
  const isCondition = type === 'condition'
  const isRouter = type === 'router'
  const isApproval = type === 'human_approval'
  const routerRoutes = String(data.routes || 'primary,secondary').split(',').map(route => route.trim()).filter(Boolean).slice(0, 8)
  const isMerge = type === 'merge'
  // AI nodes surface a worst-case $/run cost chip on the canvas itself.
  const isAiNode = type === 'ai_agent' || type === 'openai_completion' || type === 'rag_query' || type === 'format_social'
  // The cost chip must price the model the step really uses, which is the plugged-in Chat Model when there is one.
  const definitionForCost = useAppStore(state => (type === 'ai_agent' ? state.workflowDefinition : undefined))
  const effectiveData = useMemo(() => {
    if (!definitionForCost) return data as Record<string, unknown>
    // Fold only this step's plugged-in sub-nodes, the same way a run does, so the chip prices what will really run.
    const folded = foldAttachments({ nodes: definitionForCost.nodes.filter(node => node.id === id || readAttachments(definitionForCost).valid.some(item => item.sub.id === node.id && item.parent.id === id)), edges: definitionForCost.edges })
    return (folded.nodes.find(node => node.id === id)?.data ?? data) as Record<string, unknown>
  }, [definitionForCost, data, id])

  return (
    <div
      data-disabled-step={disabled ? 'true' : undefined}
      className={cn(
        'group relative rounded-xl border bg-white transition-all',
        isAiNode && 'lf-ai-card',
        'shadow-[0_1px_3px_rgba(15,23,42,0.06)] hover:shadow-[0_4px_12px_-4px_rgba(15,23,42,0.14)]',
        isApproval ? 'lf-approval-diamond h-[168px] w-[168px] !border-0 !bg-transparent !shadow-none' : 'w-[172px] border-slate-200',
        disabled && 'opacity-50 grayscale'
      )}
      style={selected ? { borderColor: accent, boxShadow: `0 0 0 1.5px ${accent}, 0 0 16px ${accent}40` } : undefined}
    >
      {/* Per-node execution status overlay. */}
      <ExecutionStatusBadge nodeId={id} />

      {/* Category accent left stripe (4px) */}

      {/* Input handles. A trigger starts the workflow, so it has no input port. */}
      {!isTriggerNodeType(type) && <Handle
        type="target"
        position={Position.Left}
        id="target-1"
        className={PORT_IN}
      />}
      {isMerge && (
        <Handle
          type="target"
          position={Position.Left}
          id="target-2"
          style={{ top: '75%' }}
          className={PORT_IN}
        />
      )}

      {/* Node content */}
      <div className={cn('relative z-[1] rounded-t-xl px-2.5 py-2', isApproval && 'flex h-full flex-col items-center justify-center px-5 text-center')}>
        {/* Header: 32px icon tile, two-line title and subtitle */}
        <div className={cn('flex items-center gap-2', isApproval && 'flex-col gap-2 text-center')}>
          <StepTile logo={logo} accent={accent} iconName={iconName} large={isApproval} />
          <div className="min-w-0 flex-1">
            <span className={cn('block line-clamp-2 text-[12px] font-semibold leading-4 text-slate-900', isApproval && 'text-[13px]', disabled && 'line-through opacity-60')}>
              {label}
            </span>
            {preview && <span className="block truncate text-[11px] leading-4 text-slate-500">{preview}</span>}
          </div>
          {disabled && <span data-testid="node-disabled-mark" title="Disabled: this step is skipped when the workflow runs" className="shrink-0 rounded bg-slate-100 px-1 text-[9px] font-medium text-slate-500">Off</span>}
          {Boolean(data.pinned) && typeof data.pinned === 'object' && (
            <span data-testid="node-pin-mark" title="Output pinned: later steps are tested against it" className="shrink-0 text-amber-600"><Pin className="w-3 h-3" /></span>
          )}
          {isAiNode && <span className="shrink-0 rounded-full border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[8px] font-semibold tracking-wide text-amber-700">AI Agent · Active</span>}
          {isAiNode && <AiCostBadge nodeType={type} data={effectiveData} />}
        </div>
      </div>
      {!isApproval && typeof data.tag === 'string' && data.tag.trim() && (
        <div className="border-t border-slate-100 px-3 py-1.5 text-[10px] text-slate-500">{data.tag}</div>
      )}

      {/* Plug-in ports (sub-nodes) hang below the step. */}
      <SubNodePorts nodeId={id} type={type} />

      {/* Output handles */}
      {!isCondition && !isRouter && !isApproval && <Handle
        type="source"
        position={Position.Right}
        id="source-1"
        className={PORT_OUT}
      />}
      {!isCondition && !isRouter && !isApproval && <AddNextButton nodeId={id} handleId="source-1" />}
      {isRouter && routerRoutes.map((route, index) => (
        <Fragment key={route}>
          <Handle type="source" position={Position.Right} id={route} style={{ top: `${((index + 1) / (routerRoutes.length + 1)) * 100}%` }} className={PORT_OUT} />
          <div className="absolute -right-0.5 text-[9px] text-slate-500 font-medium" style={{ top: `${((index + 1) / (routerRoutes.length + 1)) * 100}%`, transform: 'translate(100%, -50%)', paddingRight: '6px' }}>{route}</div>
        </Fragment>
      ))}
      {isCondition && (
        <>
          <div
            className="absolute -right-0.5 text-[9px] text-emerald-600 font-medium"
            style={{ top: 'calc(50% - 12px)', transform: 'translateX(100%)', paddingRight: '6px' }}
          >
            true
          </div>
          <Handle
            type="source"
            position={Position.Right}
            id="true"
            style={{ top: '50%' }}
            className={PORT_OUT}
          />
          <AddNextButton nodeId={id} handleId="true" top="50%" far />
          <Handle
            type="source"
            position={Position.Right}
            id="false"
            style={{ top: '75%' }}
            className={PORT_OUT}
          />
          <AddNextButton nodeId={id} handleId="false" top="75%" far />
          <div
            className="absolute -right-0.5 text-[9px] text-rose-500 font-medium"
            style={{ top: 'calc(75% - 6px)', transform: 'translateX(100%)', paddingRight: '6px' }}
          >
            false
          </div>
        </>
      )}
      {isApproval && (
        <>
          {/* Decision points of the diamond: APPROVE leaves the bottom point, REJECT the right point, review the top. */}
          <Handle type="source" position={Position.Bottom} id="approved" style={{ '--port-core': '#22C55E' } as React.CSSProperties} className={PORT_DECISION} />
          <div className="pointer-events-none absolute left-1/2 top-[calc(100%+6px)] -translate-x-1/2 rounded-md border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[9px] font-bold tracking-wide text-emerald-700" data-testid="approval-pill-approved">APPROVE</div>
          <AddNextButton nodeId={id} handleId="approved" placement="bottom" />
          <Handle type="source" position={Position.Right} id="rejected" style={{ '--port-core': '#EF4444' } as React.CSSProperties} className={PORT_DECISION} />
          <div className="pointer-events-none absolute left-[calc(100%+6px)] top-1/2 -translate-y-1/2 rounded-md border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[9px] font-bold tracking-wide text-rose-600" data-testid="approval-pill-rejected">REJECT</div>
          <AddNextButton nodeId={id} handleId="rejected" offsetX="calc(100% + 4.75rem)" />
          <Handle type="source" position={Position.Top} id="needs_review" style={{ '--port-core': '#F59E0B' } as React.CSSProperties} className={PORT_DECISION} />
          <div className="pointer-events-none absolute left-1/2 bottom-[calc(100%+6px)] -translate-x-1/2 rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold tracking-wide text-amber-700">REVIEW</div>
          <AddNextButton nodeId={id} handleId="needs_review" placement="top" />
        </>
      )}
    </div>
  )
}

const TriggerNode = memo((props: NodeProps) => (
  <BaseCustomNode {...props} type="trigger" />
))
TriggerNode.displayName = 'TriggerNode'

const ActionNode = memo((props: NodeProps) => (
  <BaseCustomNode {...props} type="action" />
))
ActionNode.displayName = 'ActionNode'

const ConditionNode = memo((props: NodeProps) => (
  <BaseCustomNode {...props} type="condition" />
))
ConditionNode.displayName = 'ConditionNode'

const AIAgentNode = memo((props: NodeProps) => (
  <BaseCustomNode {...props} type="ai_agent" />
))
AIAgentNode.displayName = 'AIAgentNode'

const TransformNode = memo((props: NodeProps) => (
  <BaseCustomNode {...props} type="transform" />
))
TransformNode.displayName = 'TransformNode'

const CodeNode = memo((props: NodeProps) => (
  <BaseCustomNode {...props} type="code" />
))
CodeNode.displayName = 'CodeNode'

const JavaScriptNode = memo((props: NodeProps) => (
  <BaseCustomNode {...props} type="javascript" />
))
JavaScriptNode.displayName = 'JavaScriptNode'

const LoopNode = memo((props: NodeProps) => (
  <BaseCustomNode {...props} type="loop" />
))
LoopNode.displayName = 'LoopNode'

const WaitNode = memo((props: NodeProps) => (
  <BaseCustomNode {...props} type="wait" />
))
WaitNode.displayName = 'WaitNode'

const MergeNode = memo((props: NodeProps) => (
  <BaseCustomNode {...props} type="merge" />
))
MergeNode.displayName = 'MergeNode'

const DelayNode = memo((props: NodeProps) => (
  <BaseCustomNode {...props} type="delay" />
))
DelayNode.displayName = 'DelayNode'
const RouterNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="router" />)
const IteratorNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="iterator" />)
const AggregatorNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="aggregator" />)
const FormulaNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="formula" />)
const MapperNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="mapper" />)
const HumanApprovalNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="human_approval" />)
const ManualHandoffNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="manual_handoff" />)
const CustomConnectorNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="custom_connector" />)
const SpreadsheetNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="spreadsheet" />)
const ZendeskTicketNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="zendesk_ticket" />)
const FreshdeskTicketNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="freshdesk_ticket" />)
const HelpScoutConversationNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="helpscout_conversation" />)
const DataStoreNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="data_store" />)
const CalendarEventNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="calendar_event" />)
const GithubNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="github" />)
const McpToolNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="mcp_tool" />)
const SubWorkflowNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="sub_workflow" />)
const WebhookTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="webhook_trigger" />)
const ManualTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="manual_trigger" />)
const ScheduleTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="schedule_trigger" />)
const EventTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="event_trigger" />)
const HttpRequestNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="http_request" />)
const GmailSendNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="gmail_send" />)
const SlackMessageNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="slack_message" />)
const WhatsappMessageNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="whatsapp_message" />)
const IntegrationActionNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="integration_action" />)
const OpenAICompletionNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="openai_completion" />)
const RagQueryNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="rag_query" />)
const FormatSocialNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="format_social" />)
const SetVariableNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="set_variable" />)
const PythonNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="python" />)
const ConversationTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="conversation_trigger" />)
const RespondToWebhookNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="respond_to_webhook" />)
const FileNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="file" />)
const ConvertNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="convert" />)
const GlassNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="glass_node" />)

export const nodeTypes: Record<NodeType, React.ComponentType<NodeProps>> = {
  trigger: TriggerNode,
  action: ActionNode,
  condition: ConditionNode,
  ai_agent: AIAgentNode,
  transform: TransformNode,
  set_variable: SetVariableNode,
  code: CodeNode,
  javascript: JavaScriptNode,
  loop: LoopNode,
  wait: WaitNode,
  merge: MergeNode,
  delay: DelayNode,
  http_request: HttpRequestNode,
  sub_workflow: SubWorkflowNode,
  webhook_trigger: WebhookTriggerNode,
  manual_trigger: ManualTriggerNode,
  schedule_trigger: ScheduleTriggerNode,
  event_trigger: EventTriggerNode,
  slack_message: SlackMessageNode,
  whatsapp_message: WhatsappMessageNode,
  integration_action: IntegrationActionNode,
  openai_completion: OpenAICompletionNode,
  rag_query: RagQueryNode,
  format_social: FormatSocialNode,
  gmail_send: GmailSendNode,
  router: RouterNode,
  iterator: IteratorNode,
  aggregator: AggregatorNode,
  formula: FormulaNode,
  mapper: MapperNode,
  human_approval: HumanApprovalNode,
  manual_handoff: ManualHandoffNode,
  custom_connector: CustomConnectorNode,
  mcp_tool: McpToolNode,
  chat_model: ChatModelNode,
  memory: MemoryNode,
  tool: ToolNode,
  spreadsheet: SpreadsheetNode,
  github: GithubNode,
  calendar_event: CalendarEventNode,
  zendesk_ticket: ZendeskTicketNode,
  freshdesk_ticket: FreshdeskTicketNode,
  helpscout_conversation: HelpScoutConversationNode,
  data_store: DataStoreNode,
  python: PythonNode,
  conversation_trigger: ConversationTriggerNode,
  respond_to_webhook: RespondToWebhookNode,
  file: FileNode,
  convert: ConvertNode,
  glass_node: GlassNode,
}
