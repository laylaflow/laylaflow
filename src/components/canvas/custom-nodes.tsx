'use client'

import { isStepDisabled } from '@/lib/disabled-steps'
import { Fragment, memo } from 'react'
import { Handle, Position, useNodeConnections, type NodeProps } from '@xyflow/react'
import { type NodeType } from '@/lib/types'
import { getNodeTypeConfig } from '@/lib/node-config'
import { isTriggerNodeType } from '@/lib/canvas-graph'
import { nodeAccentColor } from '@/lib/connector-style'
import { stepLogo } from '@/lib/app-logos'
import { readStepNote } from '@/lib/step-notes'
import { exposesErrorPort } from '@/lib/error-edge'
import { foldAttachments, normalizeMemoryRecall, normalizeToolBinding, portsFor, readAttachments, readToolIntegration, SUB_NODE_SOURCE_HANDLE, type AttachmentPort } from '@/lib/sub-nodes'
import { useAppStore } from '@/lib/store'
import { useMemo } from 'react'
import { routerRoutes } from '@/lib/card-design'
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
  ClipboardList,
  AlertTriangle,
  MessageCircle,
  CreditCard,
  Rss,
  Workflow,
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
import { Plus, Pin, Check, X } from 'lucide-react'
import { AiCostBadge } from './ai-cost-badge'
import { ExecutionStatusBadge, spineAccentColor, useNodeExecutionStatus } from './execution-status-badge'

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
  ClipboardList,
  AlertTriangle,
  MessageCircle,
  CreditCard,
  Rss,
  Workflow,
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

/** Connection ports: the approved LaylaFlow style, a white 12px circle with a dark ring (colour comes from the live connection check, see globals.css). */
const PORT_BASE = 'laylaflow-port !h-3 !w-3 !rounded-full !border-[1.5px] !border-zinc-900 !bg-white hover:!scale-125 !cursor-crosshair transition-transform'
const PORT_IN = PORT_BASE
const PORT_OUT = PORT_BASE

/** One output on a card: its handle id (kept stable, edges and the engine rely on it), where it sits and how it is labelled. */
interface CardOutput { handle: string; top: string; label?: string; tone?: 'ok' | 'warn' | 'bad' | 'neutral' }

const OUTPUT_TONE: Record<NonNullable<CardOutput['tone']>, { dot: string; pill: string }> = {
  ok: { dot: '!bg-emerald-500', pill: 'border-emerald-300 bg-emerald-50 text-emerald-800' },
  warn: { dot: '!bg-amber-400', pill: 'border-amber-300 bg-amber-50 text-amber-800' },
  bad: { dot: '!bg-rose-500', pill: 'border-rose-300 bg-rose-50 text-rose-800' },
  neutral: { dot: '!bg-slate-400', pill: 'border-zinc-400 bg-white text-zinc-700' },
}

/** Where each step sends its result. Most steps have one unlabelled output. */
/** Side-port height for the nth of `total` ports on a 96px tile, 20px clear of the edges (the approved spacing). */
function portTop(index: number, total: number): string {
  if (total <= 1) return '48px'
  return `${20 + ((96 - 40) / (total - 1)) * index}px`
}

function cardOutputs(type: string, routes: string[], defaultRoute = ''): CardOutput[] {
  if (type === 'condition') return [
    { handle: 'true', top: portTop(0, 2), label: 'true', tone: 'ok' },
    { handle: 'false', top: portTop(1, 2), label: 'false', tone: 'bad' },
  ]
  if (type === 'human_approval') return [
    { handle: 'approved', top: portTop(0, 3), label: 'Approved', tone: 'ok' },
    { handle: 'needs_review', top: portTop(1, 3), label: 'Needs Review', tone: 'warn' },
    { handle: 'rejected', top: portTop(2, 3), label: 'Rejected', tone: 'bad' },
  ]
  if (type === 'router') {
    const fallback = routes.includes(defaultRoute) ? defaultRoute : '';
    const orderedRoutes = [
      ...routes.filter((route) => route !== fallback),
      ...(fallback ? [fallback] : []),
    ];
    return orderedRoutes.map((route, index) => ({
      handle: route,
      top: portTop(index, orderedRoutes.length),
      label: route === fallback ? 'Fallback' : `Case ${index + 1}`,
      tone: route === fallback ? 'warn' as const : 'neutral' as const,
    }));
  }
  return [{ handle: 'source-1', top: '48px' }]
}

/** Event the editor listens for: add a node after this output port. */
export const ADD_NEXT_EVENT = 'laylaflow:add-next'
/** `at` is where a dragged connection was let go, so the new step lands there instead of beside the source. */
export interface AddNextDetail { nodeId: string; handleId: string; at?: { x: number; y: number } }

/** Quick-add "+" on an output port that has nothing connected yet. A branch output also shows its name until it is connected. */
function AddNextButton({ nodeId, handleId, top, label, tone }: { nodeId: string; handleId: string; top?: string; label?: string; tone?: CardOutput['tone'] }) {
  const connections = useNodeConnections({ id: nodeId, handleType: 'source', handleId })
  if (connections.length > 0) return null
  return (
    <div className="nodrag nopan absolute left-[calc(100%+0.5rem)] z-10 flex -translate-y-1/2 items-center gap-1.5" style={{ top: top ?? '50%' }}>
      {label && <span className={cn('pointer-events-none whitespace-nowrap rounded border px-1.5 py-px font-mono text-[10px] font-semibold', OUTPUT_TONE[tone ?? 'neutral'].pill)}>{label}</span>}
      <button
        type="button"
        aria-label="Add the next step"
        title="Add the next step"
        data-testid="add-next"
        onClick={event => {
          event.stopPropagation()
          window.dispatchEvent(new CustomEvent<AddNextDetail>(ADD_NEXT_EVENT, { detail: { nodeId, handleId } }))
        }}
        className="flex h-5 w-5 items-center justify-center rounded-full border-[1.5px] border-zinc-900 bg-white text-zinc-900 opacity-0 transition-colors hover:bg-zinc-900 hover:text-white focus-visible:opacity-100 group-hover:opacity-100"
      >
        <Plus className="h-3 w-3 stroke-[2.5]" />
      </button>
    </div>
  )
}

/** Event the editor listens for: add a sub-node (for example a Chat Model) and plug it into this port. */
export const ADD_SUBNODE_EVENT = 'laylaflow:add-subnode'
export interface AddSubNodeDetail { nodeId: string; handle: string }

/**
 * One plug-in port on the bottom edge of an AI step: a round port, its name inside the card, and a "+" under it
 * while nothing is plugged in. A step with several ports spreads them across the card.
 */
function SubNodePort({ nodeId, port, left }: { nodeId: string; port: AttachmentPort; left: string }) {
  const connections = useNodeConnections({ id: nodeId, handleType: 'target', handleId: port.handle })
  const plugged = connections.length >= port.max
  return (
    <>
      <Handle
        type="target"
        position={Position.Bottom}
        id={port.handle}
        style={{ left }}
        data-testid={`port-${port.handle}`}
        className="laylaflow-port !h-2.5 !w-2.5 !rounded-full !border-[1.5px] !border-zinc-900 !bg-white hover:!scale-125 !cursor-crosshair transition-transform"
      />
      <div className="pointer-events-none absolute text-[10px] font-semibold text-zinc-700" style={{ left, bottom: '5px', transform: 'translateX(-50%)' }} data-testid={`port-label-${port.handle}`}>
        {port.label.replace('Chat Model', 'Model').replace('Memory', 'Mem').replace('Tool ', 'T')}
      </div>
      {!plugged && (
        <div className="nodrag nopan absolute z-10 -translate-x-1/2" style={{ left, top: 'calc(100% + 8px)' }}>
          <button
            type="button"
            aria-label={`Add a ${port.label}`}
            title={`Add a ${port.label}`}
            data-testid="add-subnode"
            data-port={port.handle}
            onClick={event => { event.stopPropagation(); window.dispatchEvent(new CustomEvent<AddSubNodeDetail>(ADD_SUBNODE_EVENT, { detail: { nodeId, handle: port.handle } })) }}
            className="flex h-4 w-4 items-center justify-center rounded-full border-[1.5px] border-zinc-900 bg-white text-zinc-900 transition-colors hover:bg-zinc-900 hover:text-white"
          >
            <Plus className="h-2.5 w-2.5 stroke-[2.5]" />
          </button>
        </div>
      )}
    </>
  )
}

function SubNodePorts({ nodeId, type }: { nodeId: string; type: string }) {
  const ports = portsFor(type)
  return <>{ports.map((port, index) => <SubNodePort key={port.handle} nodeId={nodeId} port={port} left={`${ports.length > 2 ? 12 + index * (76 / (ports.length - 1)) : ((index + 1) / (ports.length + 1)) * 100}%`} />)}</>
}

/** A sub-node: a small round node that hangs below the step it plugs into. */
const SATELLITE_RING = 'flex h-12 w-12 items-center justify-center rounded-full border-[1.5px] border-zinc-900 bg-white'
const SATELLITE_PORT = 'laylaflow-port !h-2.5 !w-2.5 !rounded-full !border-[1.5px] !border-zinc-900 !bg-white !cursor-crosshair'
const ChatModelNode = memo(({ data, selected }: NodeProps) => {
  const provider = String(data.provider || 'openai')
  const model = String(data.model || '')
  return (
    <div className="relative flex w-[110px] flex-col items-center" data-testid="chat-model-node" title={`${provider}${model ? ` · ${model}` : ''}`}>
      <Handle type="source" position={Position.Top} id={SUB_NODE_SOURCE_HANDLE} className={SATELLITE_PORT} />
      <div className={cn(SATELLITE_RING, selected && 'ring-2 ring-zinc-900 ring-offset-2 ring-offset-[#F4F5F7]')}>
        <Brain className="h-5 w-5 text-zinc-800" />
      </div>
      <span className="mt-1.5 max-w-full truncate text-[11px] font-semibold text-zinc-800">{String(data.label || 'Chat Model')}</span>
    </div>
  )
})
ChatModelNode.displayName = 'ChatModelNode'

const MEMORY_SCOPE_TEXT: Record<string, string> = { both: 'org + project notes', org: 'org notes', project: 'project notes' }
const MemoryNode = memo(({ data, selected }: NodeProps) => {
  const settings = normalizeMemoryRecall(data)
  return (
    <div className="relative flex w-[110px] flex-col items-center" data-testid="memory-node" title={`${MEMORY_SCOPE_TEXT[settings.scopes]} · up to ${settings.limit}`}>
      <Handle type="source" position={Position.Top} id={SUB_NODE_SOURCE_HANDLE} className={SATELLITE_PORT} />
      <div className={cn(SATELLITE_RING, selected && 'ring-2 ring-zinc-900 ring-offset-2 ring-offset-[#F4F5F7]')}>
        <Database className="h-5 w-5 text-zinc-800" />
      </div>
      <span className="mt-1.5 max-w-full truncate text-[11px] font-semibold text-zinc-800">{String(data.label || 'Memory')}</span>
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
      <Handle type="source" position={Position.Top} id={SUB_NODE_SOURCE_HANDLE} className={SATELLITE_PORT} />
      <div className={cn(SATELLITE_RING, selected && 'ring-2 ring-zinc-900 ring-offset-2 ring-offset-[#F4F5F7]')}>
        <Wrench className="h-5 w-5 text-zinc-800" />
      </div>
      <span className="mt-1.5 max-w-full truncate text-[11px] font-semibold text-zinc-800">{String(data.label || 'Tool')}</span>
      <span className="sr-only" data-testid="tool-node-summary">{!binding ? (readToolIntegration(data) ? `connect ${readToolIntegration(data)}` : 'choose a credential') : `${credential ? credential.integrationId : 'app'} · ${binding.proposals ? 'read + propose' : 'read only'}`}</span>
    </div>
  )
})
ToolNode.displayName = 'ToolNode'

function BaseCustomNode({ data, selected, type, id }: NodeProps & { type: string }) {
  const config = getNodeTypeConfig(type)
  const accent = nodeAccentColor(type)
  const label = (data.label as string) || config?.label || 'Unknown Node'
  const rawPreview = getNodePreview(type, data as CustomNodeData)
  // Never repeat the step type underneath itself (an approval step previews as "Human approval").
  const preview = rawPreview && rawPreview.toLowerCase() !== (config?.label ?? '').toLowerCase() ? rawPreview : ''
  const iconName = getNodeIconName(type, config?.icon)
  const logo = stepLogo(type, data as Record<string, unknown>)
  const note = readStepNote(data as Record<string, unknown>)
  const tag = typeof data.tag === 'string' ? data.tag.trim() : ''

  const disabled = isStepDisabled({ type, data: data as Record<string, unknown> })
  const isApproval = type === 'human_approval'
  const isMerge = type === 'merge'
  const isTrigger = isTriggerNodeType(type)
  const isBranching = type === 'router' || type === 'condition'
  const configuredRouterRoutes = routerRoutes(data as Record<string, unknown>)
  const baseOutputs = cardOutputs(type, configuredRouterRoutes, String(data.defaultRoute || 'primary'))
  // The error output port renders exactly when the layout says it does
  // (outputCountFor counts it under the same exposesErrorPort rule), so an
  // error edge always anchors to a real, drawn port on the card.
  const outputs = exposesErrorPort(type, data as Record<string, unknown>)
    ? [...baseOutputs, { handle: 'error', top: portTop(baseOutputs.length, baseOutputs.length + 1), label: 'Error', tone: 'bad' as const }]
    : baseOutputs
  const pinned = Boolean(data.pinned) && typeof data.pinned === 'object'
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
  const executionStatus = useNodeExecutionStatus(id)
  const spine = spineAccentColor(executionStatus, isApproval ? '#f97316' : isTrigger ? '#10b981' : accent)
  const plugPorts = portsFor(type).length
  const isHub = plugPorts > 0
  const ring = selected ? 'ring-2 ring-zinc-900 ring-offset-2 ring-offset-[#F4F5F7]' : ''
  const iconTile = logo
    ? <img src={logo} alt="" data-testid="step-logo" draggable={false} className="h-6 w-6 object-contain" />
    : <NodeIcon name={iconName} className="h-6 w-6 text-zinc-900" />
  const chips = (
    <>
      {disabled && <span data-testid="node-disabled-mark" title="Disabled: this step is skipped when the workflow runs" className="rounded border border-zinc-300 bg-zinc-100 px-1 py-px text-[9px] font-medium text-zinc-600">Off</span>}
      {pinned && <span data-testid="node-pin-mark" title="Output pinned: later steps are tested against it" className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-1 py-px text-[9px] font-medium text-amber-800"><Pin className="h-2.5 w-2.5" />Pinned</span>}
      {isApproval && <span className="rounded border border-orange-300 bg-orange-50 px-1.5 py-px text-[9px] font-semibold text-orange-800">Human-in-the-loop</span>}
      {isAiNode && <AiCostBadge nodeType={type} data={effectiveData} />}
    </>
  )
  const hasChips = disabled || pinned || isApproval || isAiNode

  // Ports and the quick-add "+" live in one box the size of the card body, so a port's top is a share of the card height.
  const ports = (
    <>
      {!isTrigger && <Handle type="target" position={Position.Left} id="target-1" className={PORT_IN} />}
      {isMerge && <Handle type="target" position={Position.Left} id="target-2" style={{ top: portTop(1, 2) }} className={PORT_IN} />}
      {outputs.map(output => (
        <Fragment key={output.handle}>
          <Handle type="source" position={Position.Right} id={output.handle} style={{ top: output.top }} className={PORT_OUT} />
          <AddNextButton nodeId={id} handleId={output.handle} top={output.top} label={output.label} tone={output.tone} />
        </Fragment>
      ))}
    </>
  )

  const caption = (
    <div className={cn('text-center', isHub || isApproval ? 'mt-2' : 'mt-2 max-w-[140px]')}>
      <p className={cn('text-xs font-bold leading-tight text-zinc-900', disabled && 'line-through opacity-60')}>{label}</p>
      <p className="mt-0.5 truncate text-[11px] text-zinc-500">{(isBranching ? '' : preview) || (config?.label ?? type)}</p>
      {hasChips && !isHub && !isApproval && <div className="mt-1 flex flex-wrap items-center justify-center gap-1">{chips}</div>}
      {(tag || note) && (
        <div className="mt-0.5 space-y-0.5">
          {tag && <p className="truncate text-[10px] text-zinc-500">{tag}</p>}
          {note && <p data-testid="step-note" title={note} className="line-clamp-2 text-[10px] italic leading-[14px] text-zinc-500">{note}</p>}
        </div>
      )}
    </div>
  )

  return (
    <div
      data-disabled-step={disabled ? 'true' : undefined}
      data-step-type={type}
      className={cn('group relative flex select-none flex-col items-center overflow-visible', disabled && 'opacity-50 grayscale')}
    >
      {/* AI step: tinted header, plug-in ports along the bottom edge. */}
      {isHub && (
        <div className={cn('relative w-[248px] rounded-xl border-[1.5px] border-zinc-900 bg-white', ring)}>
          <ExecutionStatusBadge nodeId={id} />
          {executionStatus && <span aria-hidden data-testid="step-spine" className={cn('absolute inset-x-0 top-0 h-1 rounded-t-[10px]', spine.pulse && 'animate-pulse')} style={{ backgroundColor: spine.color }} />}
          <div className="flex items-start gap-2.5 rounded-t-[10px] border-b border-zinc-900 bg-indigo-50/80 px-3.5 py-2.5">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-900 bg-white">
              {logo ? <img src={logo} alt="" data-testid="step-logo" draggable={false} className="h-5 w-5 object-contain" /> : <NodeIcon name={iconName} className="h-5 w-5 text-indigo-600" />}
            </div>
            <div className="min-w-0">
              <h3 className={cn('truncate text-xs font-bold text-zinc-900', disabled && 'line-through opacity-60')}>{label}</h3>
              <p className="truncate text-[11px] text-zinc-600">{preview || (config?.label ?? type)}</p>
              {hasChips && <div className="mt-1.5 flex flex-wrap items-center gap-1">{chips}</div>}
            </div>
          </div>
          <div className="h-7" />
          {ports}
          <SubNodePorts nodeId={id} type={type} />
        </div>
      )}

      {/* Human approval: wider card with an orange tab and who reviews it. */}
      {isApproval && (
        <>
          <div className={cn('relative w-[224px] rounded-xl border-[1.5px] border-zinc-900 bg-white', ring)}>
            <ExecutionStatusBadge nodeId={id} />
            <span aria-hidden data-testid="step-spine" className={cn('absolute inset-y-0 left-0 w-1.5 rounded-l-[10px] border-r border-zinc-900', spine.pulse && 'animate-pulse')} style={{ backgroundColor: spine.color }} />
            <div className="py-2.5 pl-4 pr-3">
              <div className="flex items-center gap-2">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-zinc-900 bg-orange-100">
                  {logo ? <img src={logo} alt="" data-testid="step-logo" draggable={false} className="h-4 w-4 object-contain" /> : <NodeIcon name={iconName} className="h-5 w-5 text-orange-600" />}
                </div>
                <div className="min-w-0">
                  <p className="truncate text-[11px] font-bold text-zinc-900">{String(data.approvers || 'Human approval')}</p>
                  {hasChips && <div className="flex flex-wrap items-center gap-1">{chips}</div>}
                </div>
              </div>
              <div className="nodrag nopan mt-2.5 grid grid-cols-2 gap-1.5" onPointerDown={event => event.stopPropagation()}>
                <button type="button" data-testid="approval-approve" onClick={event => { event.stopPropagation(); window.dispatchEvent(new CustomEvent('laylaflow:approval-decision', { detail: { nodeId: id, decision: 'approved' } })) }} className="flex items-center justify-center gap-1 rounded-md border border-emerald-600 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800 transition-colors hover:bg-emerald-100"><Check className="h-3 w-3" /> Approve</button>
                <button type="button" data-testid="approval-reject" onClick={event => { event.stopPropagation(); window.dispatchEvent(new CustomEvent('laylaflow:approval-decision', { detail: { nodeId: id, decision: 'rejected' } })) }} className="flex items-center justify-center gap-1 rounded-md border border-rose-600 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-800 transition-colors hover:bg-rose-100"><X className="h-3 w-3" /> Reject</button>
              </div>
            </div>
            {ports}
          </div>
          {caption}
        </>
      )}

      {/* Everything else: the square tile with the title underneath. */}
      {!isHub && !isApproval && (
        <>
          <div className={cn('relative h-[96px] w-[104px] rounded-xl border-[1.5px] border-zinc-900 bg-white', isTrigger && 'rounded-l-2xl', ring)}>
            <ExecutionStatusBadge nodeId={id} />
            <div className="absolute inset-0 flex flex-col items-center justify-center overflow-hidden rounded-[inherit] px-2 text-center">
              {isTrigger && <span aria-hidden data-testid="step-spine" className={cn('absolute inset-y-0 left-0 w-1.5 border-r border-zinc-900', spine.pulse && 'animate-pulse')} style={{ backgroundColor: spine.color }} />}
              {iconTile}
              {isBranching && preview && <span className="mt-1 line-clamp-2 font-mono text-[9px] leading-tight text-zinc-600">{preview}</span>}
            </div>
            {isBranching && <div aria-hidden className="absolute -top-2 left-1/2 h-3.5 w-3.5 -translate-x-1/2 rotate-45 border border-zinc-900 bg-amber-400" />}
            {ports}
          </div>
          {caption}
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
const FormTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="form_trigger" />)
const EmailTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="email_trigger" />)
const ErrorTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="error_trigger" />)
const WhatsappTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="whatsapp_trigger" />)
const PaymentTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="payment_trigger" />)
const RssTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="rss_trigger" />)
const SubworkflowTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="subworkflow_trigger" />)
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
const JarvisTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="jarvis_trigger" />)
const RespondToWebhookNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="respond_to_webhook" />)
const FileNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="file" />)
const ConvertNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="convert" />)
const GlassNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="glass_node" />)
const DataCompareNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="data_compare" />)
const NoopNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="noop" />)
const DebugNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="debug" />)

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
  form_trigger: FormTriggerNode,
  email_trigger: EmailTriggerNode,
  error_trigger: ErrorTriggerNode,
  whatsapp_trigger: WhatsappTriggerNode,
  payment_trigger: PaymentTriggerNode,
  rss_trigger: RssTriggerNode,
  subworkflow_trigger: SubworkflowTriggerNode,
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
  jarvis_trigger: JarvisTriggerNode,
  respond_to_webhook: RespondToWebhookNode,
  file: FileNode,
  convert: ConvertNode,
  glass_node: GlassNode,
  data_compare: DataCompareNode,
  noop: NoopNode,
  debug: DebugNode,
}
