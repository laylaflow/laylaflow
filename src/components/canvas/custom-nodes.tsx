'use client'

import { isStepDisabled } from '@/lib/disabled-steps'
import { readStepNote } from '@/lib/step-notes'
import { Fragment, memo } from 'react'
import { Handle, Position, useNodeConnections, type NodeProps } from '@xyflow/react'
import { type NodeType } from '@/lib/types'
import { getNodeTypeConfig } from '@/lib/node-config'
import { isTriggerNodeType } from '@/lib/canvas-graph'
import { exposesErrorPort } from '@/lib/error-edge'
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
  Reply,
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
  FileText,
  Save,
  Send,
  Table,
  Filter,
  CheckCircle,
  ChevronDown,
  Plus,
  Pin,
  type LucideIcon,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { stepLogo } from '@/lib/app-logos'
import { AiCostBadge } from './ai-cost-badge'
import { NEON, useCanvasStyle } from '@/lib/canvas-style'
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
  Reply,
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
    case 'python': return 'Terminal'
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
    case 'convert': return 'Wrench'
    case 'file': return 'FileText'
    case 'respond_to_webhook': return 'Reply'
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
    case 'event_trigger':
    case 'conversation_trigger': {
      const method = (data.method as string) || ''
      const path = (data.path as string) || ''
      const cron = (data.cron as string) || ''
      if (nodeType === 'schedule_trigger') return cron ? `Cron: ${cron}` : 'No cron set'
      if (nodeType === 'conversation_trigger') {
        const channel = (data.channel as string) || ''
        const fastPath = (data.fastPathEnabled as boolean) ?? true
        return `${channel || 'No channel'}${fastPath ? ' · fast-path' : ''}`
      }
      if (nodeType === 'event_trigger') {
        const integration = (data.integration as string) || ''
        const event = (data.event as string) || ''
        if (!integration) return 'No integration set'
        // The step's name already says the app and event; showing ids like facebook_pages · new_item is noise.
        return event ? '' : 'Choose what to watch for'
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
      // The step's name already says the app and action; only an unfinished step needs a hint.
      if (nodeType === 'integration_action') return data.integration && data.operation ? '' : 'Choose an app action'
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
    case 'convert': return ({ hash: 'Fingerprint text', xml_to_json: 'XML to data', json_to_xml: 'Data to XML', date_format: 'Format a date', date_add: 'Add to a date', date_diff: 'Days between dates', date_start_of: 'Start of a period' } as Record<string, string>)[String(data.operation || 'date_format')] || 'Data Tools'
    case 'file': return ({ create_text: 'Create text file', from_base64: 'File from base64', download: 'Download file', read_text: 'Read file text', parse_csv: 'CSV to rows', parse_json: 'Read JSON', to_csv: 'Rows to CSV', to_base64: 'File to base64' } as Record<string, string>)[String(data.operation || 'parse_csv')] || 'File'
    case 'respond_to_webhook': return `Reply ${String(data.statusCode ?? 200)} (${data.contentType === 'text' ? 'text' : 'JSON'})`
    case 'wait':
    case 'delay': {
      const dur = data.duration ?? data.seconds
      const unit = (data.unit as string) || 'ms'
      if (dur === undefined || dur === null || dur === '') return 'Set how long to wait'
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
const PORT_OUT = 'laylaflow-port laylaflow-port !h-2.5 !w-4 !rounded-full !border-0 !bg-indigo-600 hover:!scale-125 !cursor-crosshair transition-all'
const PORT_IN = 'laylaflow-port laylaflow-port !h-3.5 !w-2.5 !rounded-[5px] !border-2 !border-teal-500 !bg-white hover:!bg-teal-50 hover:!scale-125 !cursor-crosshair transition-all'

/** Event the editor listens for: add a node after this output port. */
export const ADD_NEXT_EVENT = 'laylaflow:add-next'
/** `at` is where a dragged connection was let go, so the new step lands there instead of beside the source. */
export interface AddNextDetail { nodeId: string; handleId: string; at?: { x: number; y: number } }

/** Quick-add "+" on an output port that has nothing connected yet. */
function AddNextButton({ nodeId, handleId, top, far, neon }: { nodeId: string; handleId: string; top?: string; far?: boolean; neon?: boolean }) {
  const connections = useNodeConnections({ id: nodeId, handleType: 'source', handleId })
  if (connections.length > 0) return null
  return (
    <div className={cn('nodrag nopan absolute z-10 flex -translate-y-1/2 items-center opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100', far ? 'left-[calc(100%+1.25rem)]' : 'left-[calc(100%+0.5rem)]')} style={{ top: top ?? '50%' }}>
      <span aria-hidden className={cn('h-0 w-4 border-t border-dashed', neon ? 'border-slate-600' : 'border-slate-300')} />
      <button
        type="button"
        aria-label="Add the next step"
        title="Add the next step"
        data-testid="add-next"
        onClick={event => {
          event.stopPropagation()
          window.dispatchEvent(new CustomEvent<AddNextDetail>(ADD_NEXT_EVENT, { detail: { nodeId, handleId } }))
        }}
        className={cn('flex h-5 w-5 items-center justify-center rounded-full border shadow-sm transition-colors', neon
          ? 'border-cyan-400/50 bg-slate-900/80 text-cyan-300 shadow-[0_0_8px_rgba(56,189,248,0.35)] hover:border-cyan-300 hover:bg-cyan-400 hover:text-slate-900'
          : 'border-slate-300 bg-white text-slate-400 hover:border-emerald-500 hover:bg-emerald-500 hover:text-white')}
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
function SubNodePort({ nodeId, port, left, neon }: { nodeId: string; port: AttachmentPort; left: string; neon?: boolean }) {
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
        className={cn('laylaflow-port laylaflow-port !h-2.5 !w-2.5 !rotate-45 !rounded-[2px] !border-2 !cursor-crosshair transition-all', neon
          ? '!border-purple-300 !bg-[#0d111c] !shadow-[0_0_8px_rgba(168,85,247,0.8)] hover:!border-cyan-300'
          : '!border-violet-400 !bg-white hover:!border-emerald-500 hover:!bg-emerald-50')}
      />
      <div
        className={cn('pointer-events-none absolute whitespace-nowrap text-[8px] font-semibold tracking-tight', neon ? 'text-slate-300' : 'text-slate-600')}
        style={{ left, top: 'calc(100% + 8px)', transform: 'translateX(-50%)' }}
        data-testid={`port-label-${port.handle}`}
        data-connected={any ? 'true' : 'false'}
        title={`${port.label}${any ? ' connected' : ' not connected'}`}
        aria-label={`${port.label} port${any ? ', connected' : ', empty'}`}
      >
        {port.accepts === 'tool' ? `T${port.handle.slice(-1)}` : port.label === 'Chat Model' ? 'Model' : 'Memory'}{any ? '' : ' *'}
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
            className={cn('flex h-5 w-5 items-center justify-center rounded-full border shadow-sm transition-colors', neon
              ? 'border-purple-400/50 bg-slate-900/80 text-purple-300 shadow-[0_0_8px_rgba(168,85,247,0.35)] hover:border-purple-300 hover:bg-purple-400 hover:text-slate-900'
              : 'border-violet-300 bg-white text-violet-400 hover:border-emerald-500 hover:bg-emerald-500 hover:text-white')}
          >
            <Plus className="h-3 w-3" />
          </button>
        </div>
      )}
    </>
  )
}

function SubNodePorts({ nodeId, type, neon }: { nodeId: string; type: string; neon?: boolean }) {
  const ports = portsFor(type)
  return <>{ports.map((port, index) => <SubNodePort key={port.handle} nodeId={nodeId} port={port} neon={neon} left={`${ports.length > 2 ? 14 + index * (72 / (ports.length - 1)) : ((index + 1) / (ports.length + 1)) * 100}%`} />)}</>
}

/** A sub-node: a small round node that hangs below the step it plugs into. */
const ChatModelNode = memo(({ data, selected }: NodeProps) => {
  const provider = String(data.provider || 'openai')
  const model = String(data.model || '')
  return (
    <div className="relative flex w-[110px] flex-col items-center" data-testid="chat-model-node">
      <Handle type="source" position={Position.Top} id={SUB_NODE_SOURCE_HANDLE} className="laylaflow-port laylaflow-port !h-2.5 !w-2.5 !rotate-45 !rounded-[2px] !border-2 !border-violet-400 !bg-white !cursor-crosshair" />
      <div className={cn('relative flex h-14 w-[72px] items-center justify-center rounded-2xl border border-violet-200 bg-violet-50 shadow-sm transition-shadow hover:shadow-md', selected && 'ring-2 ring-emerald-500 shadow-emerald-500/20 shadow-lg')}>
        <Brain className="h-6 w-6 text-violet-500" />
      <span className="absolute -bottom-2 rounded-full border border-violet-200 bg-white px-1.5 text-[8px] font-semibold uppercase tracking-wide text-violet-600">Model</span>
      </div>
      <span className="mt-3 max-w-full truncate text-[11px] font-medium text-slate-700">{String(data.label || 'Chat Model')}</span>
      <span className="max-w-full truncate text-[9px] text-slate-400">{provider}{model ? ` · ${model}` : ''}</span>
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
      <div className={cn('relative flex h-14 w-[72px] items-center justify-center rounded-2xl border border-sky-200 bg-sky-50 shadow-sm transition-shadow hover:shadow-md', selected && 'ring-2 ring-emerald-500 shadow-emerald-500/20 shadow-lg')}>
        <Database className="h-6 w-6 text-sky-500" />
      <span className="absolute -bottom-2 rounded-full border border-sky-200 bg-white px-1.5 text-[8px] font-semibold uppercase tracking-wide text-sky-600">Memory</span>
      </div>
      <span className="mt-3 max-w-full truncate text-[11px] font-medium text-slate-700">{String(data.label || 'Memory')}</span>
      <span className="max-w-full truncate text-[9px] text-slate-400">{MEMORY_SCOPE_TEXT[settings.scopes]} · up to {settings.limit}</span>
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
      <div className={cn('relative flex h-14 w-[72px] items-center justify-center rounded-2xl border border-amber-200 bg-amber-50 shadow-sm transition-shadow hover:shadow-md', selected && 'ring-2 ring-emerald-500 shadow-emerald-500/20 shadow-lg')}>
        <Wrench className="h-6 w-6 text-amber-500" />
      <span className="absolute -bottom-2 rounded-full border border-amber-200 bg-white px-1.5 text-[8px] font-semibold uppercase tracking-wide text-amber-600">Tool</span>
      </div>
      <span className="mt-3 max-w-full truncate text-[11px] font-medium text-slate-700">{String(data.label || 'Tool')}</span>
      <span className="max-w-full truncate text-[9px] text-slate-400" data-testid="tool-node-summary">{!binding ? (readToolIntegration(data) ? `connect ${readToolIntegration(data)}` : 'choose a credential') : `${credential ? credential.integrationId : 'app'} · ${binding.proposals ? 'read + propose' : 'read only'}`}</span>
    </div>
  )
})
ToolNode.displayName = 'ToolNode'


// ─── Neon card: the compact dark-glass look of the canvas ────────────
const NEON_PORT_IN = 'laylaflow-port laylaflow-port !h-3.5 !w-3.5 !rounded-full !border-2 !border-cyan-500 !bg-white !shadow-[0_0_8px_rgba(6,182,212,0.35)] hover:!scale-125 hover:!bg-cyan-50 !cursor-crosshair transition-all'
const NEON_PORT_OUT = 'laylaflow-port laylaflow-port !h-3.5 !w-3.5 !rounded-full !border-2 !border-violet-500 !bg-white !shadow-[0_0_8px_rgba(139,92,246,0.35)] hover:!scale-125 hover:!bg-violet-50 !cursor-crosshair transition-all'
const NEON_STATE_DOT: Record<string, { color: string; label: string; pulse?: boolean }> = {
  success: { color: '#34d399', label: 'Success' },
  error: { color: '#fb7185', label: 'Error' },
  running: { color: '#fbbf24', label: 'Running', pulse: true },
  waiting: { color: '#c084fc', label: 'Waiting' },
  skipped: { color: '#94a3b8', label: 'Skipped' },
  pending: { color: '#cbd5e1', label: 'Pending' },
  timeout: { color: '#fb923c', label: 'Timed out' },
}
/** Opens the selected node's real configuration panel from its card. */
export const OPEN_NODE_PROPERTIES_EVENT = 'laylaflow:open-node-properties'

/** The ring: a 1.5px purple-to-cyan border drawn with a mask so the glass fill stays dark and see-through. */
const NEON_RING_STYLE: React.CSSProperties = {
  padding: '1.5px',
  background: `linear-gradient(135deg, ${NEON.purple}, ${NEON.cyan})`,
  WebkitMask: 'linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)',
  WebkitMaskComposite: 'xor',
  mask: 'linear-gradient(#fff 0 0) content-box exclude, linear-gradient(#fff 0 0)',
}

function getNodeConfigSummary(type: string, data: Record<string, unknown>): string {
  if (type === 'ai_agent' || type === 'openai_completion' || type === 'rag_query') {
    return String(data.model || data.provider || 'Choose AI model')
  }
  if (type === 'schedule_trigger') return String(data.cron || 'Set schedule')
  if (type === 'human_approval') return String(data.approvers || 'Choose approver')
  if (type === 'router') return String(data.routes || 'Configure routes')
  if (type === 'condition') return String(data.condition || 'Set condition')
  if (type === 'delay' || type === 'wait') return data.seconds ? `Wait ${String(data.seconds)} seconds` : 'Set delay'
  if (type === 'gmail_send') return String(data.credentialId ? 'Gmail connected' : 'Connect Gmail')
  if (type === 'slack_message') return String(data.channel ? `#${String(data.channel)}` : 'Choose Slack channel')
  if (type === 'integration_action') return String(data.integration || 'Choose app connection')
  if (type === 'webhook_trigger') return String(data.method || 'Configure webhook')
  return 'Edit node settings'
}

interface NeonCardProps {
  id: string
  type: string
  data: Record<string, unknown>
  selected?: boolean
  label: string
  preview: string
  logo: string | null | undefined
  iconName: string
  disabled: boolean
  executionStatus: string | null
  routerRoutes: string[]
  isCondition: boolean
  isRouter: boolean
  isApproval: boolean
  isMerge: boolean
  withErrorPort: boolean
  isAiNode: boolean
  effectiveData: Record<string, unknown>
}

function NeonCard({ id, type, data, selected, label, preview, logo, iconName, disabled, executionStatus, routerRoutes, isCondition, isRouter, isApproval, isMerge, withErrorPort, isAiNode, effectiveData }: NeonCardProps) {
  const accent = isTriggerNodeType(type)
    ? '#059669'
    : type === 'ai_agent'
      ? '#7c3aed'
      : isApproval
        ? '#0284c7'
        : isRouter || isCondition
          ? '#6d28d9'
          : type === 'delay' || type === 'wait'
            ? '#2563eb'
            : type === 'gmail_send' || type === 'slack_message' || type === 'whatsapp_message' || type === 'integration_action' || type === 'action'
              ? '#059669'
              : '#2563eb'
  const state = executionStatus ? NEON_STATE_DOT[executionStatus] : null
  const dot = disabled ? { color: '#64748b', label: 'Off', pulse: false }
    : state ? { color: state.color, label: state.label, pulse: Boolean(state.pulse) }
    : { color: accent, label: 'Ready', pulse: false }
  const note = readStepNote(data)
  const hasSubPorts = portsFor(type).length > 0
  const pinned = Boolean(data.pinned || data.pinnedOutput) && typeof (data.pinned ?? data.pinnedOutput) === 'object'
  const deterministic = Boolean(data.deterministicOutput) && typeof data.deterministicOutput === 'object'
  const branches: Array<{ handle: string; label: string; top: string; tone: string }> = isCondition
    ? [{ handle: 'true', label: 'Yes', top: '36%', tone: 'text-emerald-700' }, { handle: 'false', label: 'No', top: '64%', tone: 'text-rose-700' }]
    : isApproval
      ? [{ handle: 'approved', label: 'Approved', top: '36%', tone: 'text-emerald-700' }, { handle: 'rejected', label: 'Rejected', top: '64%', tone: 'text-rose-700' }]
      : isRouter
        ? routerRoutes.map((route, index) => ({ handle: route, label: route, top: `${((index + 1) / (routerRoutes.length + 1)) * 100}%`, tone: 'text-slate-600' }))
        : []
  const openProperties = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    window.dispatchEvent(new CustomEvent(OPEN_NODE_PROPERTIES_EVENT, { detail: { nodeId: id } }))
  }
  const controlClass = 'nodrag nopan flex min-w-0 w-full items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-left text-[12px] font-medium text-slate-800 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-colors hover:border-slate-300 hover:bg-slate-50'

  return (
    <div
      data-testid="neon-node"
      data-disabled-step={disabled ? 'true' : undefined}
      className={cn('group relative min-h-[150px] w-[252px] rounded-[18px] border-2 bg-white transition-all', disabled && 'opacity-60 grayscale')}
      style={{
        borderColor: disabled ? '#cbd5e1' : accent,
        boxShadow: selected
          ? `0 0 0 3px ${accent}26, 0 12px 28px rgba(15,23,42,0.13)`
          : '0 8px 22px rgba(15,23,42,0.08), 0 2px 5px rgba(15,23,42,0.04)',
      }}
    >
      {!isTriggerNodeType(type) && (
        <Handle
          type="target"
          position={Position.Left}
          id="target-1"
          style={{ background: '#fff', borderColor: accent, boxShadow: `0 0 0 2px #fff, 0 0 0 4px ${accent}25` }}
          className="!h-3.5 !w-3.5 !rounded-full !border-[3px] !border-solid"
        />
      )}
      {isMerge && (
        <Handle
          type="target"
          position={Position.Left}
          id="target-2"
          style={{ top: '68%', background: '#fff', borderColor: accent, boxShadow: `0 0 0 2px #fff, 0 0 0 4px ${accent}25` }}
          className="!h-3.5 !w-3.5 !rounded-full !border-[3px] !border-solid"
        />
      )}

      <div className="flex flex-col gap-3 p-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
            style={{ background: accent, boxShadow: `0 3px 8px ${accent}30` }}
          >
            {logo
              ? <img src={logo} alt="" data-testid="step-logo" draggable={false} className="h-7 w-7 rounded-md bg-white object-contain p-1" />
              : <NodeIcon name={iconName} className="h-5 w-5 text-white" style={{ color: '#fff' }} />}
          </div>
          <div className="min-w-0 flex-1">
            <p title={label} className={cn('truncate text-[15px] font-bold leading-tight text-slate-900', disabled && 'line-through text-slate-400')}>{label}</p>
            {preview && <p title={preview} className="mt-1 line-clamp-2 text-[11px] leading-snug text-slate-600">{preview}</p>}
          </div>
          <span
            data-testid="node-status-dot"
            data-state={disabled ? 'off' : executionStatus ?? 'ready'}
            title={dot.label}
            aria-label={dot.label}
            className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[9px] font-semibold"
            style={{ color: dot.color, background: `${dot.color}18` }}
          >
            <span className={cn('h-1.5 w-1.5 rounded-full', dot.pulse && 'animate-pulse')} style={{ backgroundColor: dot.color }} />
            {dot.label}
          </span>
        </div>

        <div className="h-px w-full bg-slate-100" />

        {isAiNode ? (
          <>
            <button type="button" className={controlClass} aria-label={`Configure ${label} model`} title="Choose AI model and settings" onClick={openProperties}>
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50">
                <Brain className="h-4 w-4 text-slate-700" />
              </span>
              <span className="min-w-0 flex-1 truncate">{String(data.model || data.provider || 'Choose AI model')}</span>
              <ChevronDown className="h-4 w-4 shrink-0 text-slate-500" />
            </button>
            <button type="button" onClick={openProperties} className="nodrag nopan flex w-full items-center justify-center gap-2 rounded-xl border border-violet-100 bg-violet-50 px-3 py-2 text-[12px] font-semibold text-violet-800 transition-colors hover:bg-violet-100" aria-label="Configure AI agent tools">
              <Sparkles className="h-4 w-4" />
              With Tools
              <span className="ml-1"><AiCostBadge nodeType={type} data={effectiveData} /></span>
            </button>
          </>
        ) : (
          <button type="button" className={controlClass} aria-label={`Configure ${label}`} title={`Configure ${label}`} onClick={openProperties}>
            <span className="min-w-0 flex-1 truncate">{getNodeConfigSummary(type, data)}</span>
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-500" />
          </button>
        )}
      </div>

      {branches.map(branch => (
        <Fragment key={branch.handle}>
          <span className={cn('pointer-events-none absolute right-3 -translate-y-1/2 text-[9px] font-semibold', branch.tone)} style={{ top: branch.top }}>{branch.label}</span>
          <Handle type="source" position={Position.Right} id={branch.handle} style={{ top: branch.top, background: accent, borderColor: '#fff', boxShadow: `0 0 0 2px ${accent}30` }} className="!h-3.5 !w-3.5 !rounded-full !border-[3px] !border-solid" />
          <AddNextButton nodeId={id} handleId={branch.handle} top={branch.top} far neon />
        </Fragment>
      ))}
      {branches.length === 0 && (
        <>
          <Handle type="source" position={Position.Right} id="source-1" style={{ background: accent, borderColor: '#fff', boxShadow: `0 0 0 2px ${accent}30` }} className="!h-3.5 !w-3.5 !rounded-full !border-[3px] !border-solid" />
          <AddNextButton nodeId={id} handleId="source-1" neon />
        </>
      )}
      {withErrorPort && (
        <>
          <span className="pointer-events-none absolute right-3.5 -translate-y-1/2 text-[9px] font-semibold text-amber-700" style={{ top: '86%' }}>Error</span>
          <Handle type="source" position={Position.Right} id="error" style={{ top: '86%', background: '#f59e0b', borderColor: '#fff', boxShadow: '0 0 0 2px rgba(245,158,11,0.25)' }} className="!h-3.5 !w-3.5 !rounded-full !border-[3px] !border-solid" />
          <AddNextButton nodeId={id} handleId="error" top="86%" far neon />
        </>
      )}

      <SubNodePorts nodeId={id} type={type} neon />

      {note && (
        <div className={cn('absolute left-1/2 w-[160px] -translate-x-1/2 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-center text-[9px] italic leading-snug text-amber-800', hasSubPorts ? 'top-[calc(100%+3.25rem)]' : 'top-[calc(100%+0.5rem)]')} data-testid="step-note">
          <span className="line-clamp-2">{note}</span>
        </div>
      )}
      {pinned && <span data-testid="node-pin-mark" title="Output pinned: later steps are tested against it" className="absolute -top-2 -left-2 rounded-full bg-cyan-100 p-1 text-cyan-700"><Pin className="h-3 w-3" /></span>}
      {deterministic && <span data-testid="node-deterministic-mark" title="Deterministic: this step returns its pinned answer without calling the model" className="absolute -bottom-2 -left-2 rounded-full bg-violet-100 p-1 text-violet-700"><Zap className="h-3 w-3" /></span>}
    </div>
  )
}

function BaseCustomNode({ data, selected, type, id }: NodeProps & { type: string }) {
  const config = getNodeTypeConfig(type)
  const color = config?.color || '#6b7280'
  const label = (data.label as string) || config?.label || 'Unknown Node'
  const preview = getNodePreview(type, data as CustomNodeData)
  const iconName = getNodeIconName(type, config?.icon)
  const logo = stepLogo(type, data as Record<string, unknown>)

  const disabled = isStepDisabled({ type, data: data as Record<string, unknown> })
  // "Calm canvas, loud state": the left spine shows the step-type color while nothing runs, and
  // switches to the run-state color (pulsing while in flight) for the selected execution.
  const executionStatus = useNodeExecutionStatus(id)
  const isCondition = type === 'condition'
  const isRouter = type === 'router'
  const isApproval = type === 'human_approval'
  const routerRoutes = String(data.routes || 'primary,secondary').split(',').map(route => route.trim()).filter(Boolean).slice(0, 8)
  const isMerge = type === 'merge'
  // Steps that opted into "Continue on Error" expose a second output: the
  // failure travels down this port instead of stopping the run.
  const withErrorPort = exposesErrorPort(type, data as Record<string, unknown>)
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

  const isTerminal = type === 'end' || type === 'end_node'
  const statusLabel = disabled ? 'Disabled' : executionStatus ? String(executionStatus).replace(/_/g, ' ') : type === 'human_approval' ? 'Waiting' : type === 'ai_agent' ? 'Active' : isTerminal ? 'Complete' : 'Ready'
  const statusTone = disabled ? 'bg-slate-100 text-slate-500' : executionStatus === 'running' ? 'bg-amber-100 text-amber-700' : executionStatus === 'error' || executionStatus === 'timeout' ? 'bg-rose-100 text-rose-700' : executionStatus === 'success' ? 'bg-emerald-100 text-emerald-700' : executionStatus === 'waiting' ? 'bg-amber-100 text-amber-700' : executionStatus === 'skipped' || executionStatus === 'pending' ? 'bg-slate-100 text-slate-600' : type === 'human_approval' ? 'bg-amber-100 text-amber-700' : type === 'ai_agent' ? 'bg-violet-100 text-violet-700' : 'bg-emerald-100 text-emerald-700'
  const cardTitle = isTriggerNodeType(type) ? 'Trigger' : type === 'human_approval' ? 'Approval' : label
  const selectorValue = type === 'schedule_trigger' ? 'Schedule Trigger'
    : type === 'ai_agent' ? String(data.model || 'Choose model')
    : type === 'human_approval' ? String(data.approvers || 'Choose approver')
    : type === 'gmail_send' ? 'Gmail'
    : type === 'slack_message' ? '# ' + String(data.channel || 'general')
    : type === 'whatsapp_message' ? 'WhatsApp'
    : type === 'delay' || type === 'wait' ? String(data.duration ?? data.seconds ?? 5) + ' ' + String(data.unit || 'minutes')
    : type === 'router' || type === 'condition' ? String(data.condition || data.routes || 'Add a condition')
    : type === 'integration_action' ? String(data.integration || 'Select app')
    : type === 'action' ? String(data.integration || data.operation || preview || 'Choose an action')
    : type === 'http_request' ? String(data.method || 'GET')
    : preview || label
  const previewLine = preview && preview !== selectorValue && !['schedule_trigger', 'ai_agent', 'human_approval', 'gmail_send', 'slack_message', 'whatsapp_message', 'delay', 'wait', 'router', 'condition', 'integration_action'].includes(type) ? preview : ''
  return (
    <div
      data-testid="workflow-node-card"
      data-node-type={type}
      data-disabled-step={disabled ? 'true' : undefined}
      className={cn(
        'group relative w-[260px] rounded-[20px] border bg-white shadow-[0_8px_22px_rgba(15,23,42,0.08)] transition-[box-shadow,transform,border-color] duration-150 hover:-translate-y-0.5 hover:shadow-[0_12px_28px_rgba(15,23,42,0.12)]',
        disabled && 'opacity-60',
        selected && 'ring-2 ring-offset-2 shadow-[0_14px_32px_rgba(15,23,42,0.14)]'
      )}
      style={{ borderColor: selected ? color : `${color}99`, ...(selected ? { '--tw-ring-color': color } as React.CSSProperties : {}) }}
    >
      <ExecutionStatusBadge nodeId={id} />
      {!isTriggerNodeType(type) && <Handle type="target" position={Position.Left} id="target-1" className="!h-3.5 !w-3.5 !rounded-full !border-[3px] !border-white !bg-slate-900 !shadow-[0_0_0_1px_rgba(15,23,42,0.18)]" />}
      {isMerge && <Handle type="target" position={Position.Left} id="target-2" style={{ top: '75%' }} className="!h-3.5 !w-3.5 !rounded-full !border-[3px] !border-white !bg-slate-900 !shadow-[0_0_0_1px_rgba(15,23,42,0.18)]" />}
      <div className="p-3.5">
        <div className="mb-2.5 flex items-center gap-2.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style={{ backgroundColor: `${color}18`, color }}>
            {logo ? <img src={logo} alt="" data-testid="step-logo" draggable={false} className="h-6 w-6 object-contain" /> : <NodeIcon name={iconName} className="h-5 w-5" style={{ color }} />}
          </div>
          <div className="min-w-0 flex-1">
            <p title={label} className="canvas-node-copy truncate text-[15px] font-semibold leading-5 text-slate-900">{cardTitle}</p>
            <p className="mt-0.5 truncate text-[11px] font-medium text-slate-500">{config?.description || type.replace(/_/g, ' ')}</p>
          </div>
          <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[10px] font-semibold capitalize', statusTone)}>
            <span className="h-1.5 w-1.5 rounded-full bg-current" />{statusLabel}
          </span>
        </div>
        {previewLine && <p className="mb-3 min-h-4 pl-[50px] text-[12px] leading-4 text-slate-600 line-clamp-2">{previewLine}</p>}
        {isAiNode && <div className="mb-2 pl-[50px]"><AiCostBadge nodeType={type} data={effectiveData} /></div>}
        {readStepNote(data as Record<string, unknown>) && <p className="mb-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[10px] italic text-amber-800" data-testid="step-note">{readStepNote(data as Record<string, unknown>)}</p>}
        <button type="button" className="nodrag flex min-h-10 w-full items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 text-left transition-colors hover:border-slate-300 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30" onClick={event => { event.stopPropagation(); window.dispatchEvent(new CustomEvent(OPEN_NODE_PROPERTIES_EVENT, { detail: { nodeId: id } })) }} aria-label={`Configure ${label}`}>
          {logo ? <img src={logo} alt="" className="h-4 w-4 shrink-0 object-contain" /> : <NodeIcon name={iconName} className="h-4 w-4 shrink-0 text-slate-500" />}
          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-slate-700">{selectorValue}</span>
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
        </button>
      </div>
      <SubNodePorts nodeId={id} type={type} />
      {!isCondition && !isRouter && !isApproval && !isTerminal && <Handle type="source" position={Position.Right} id="source-1" className={cn('!h-3.5 !w-3.5 !rounded-full !border-[3px] !border-white !shadow-[0_0_0_1px_rgba(15,23,42,0.18)]', '!bg-emerald-600')} />}
      {!isCondition && !isRouter && !isApproval && !isTerminal && <AddNextButton nodeId={id} handleId="source-1" />}
      {isRouter && routerRoutes.map((route, index) => (
        <Fragment key={route}>
          <Handle type="source" position={Position.Right} id={route} style={{ top: `${((index + 1) / (routerRoutes.length + 1)) * 100}%` }} className="!h-3.5 !w-3.5 !rounded-full !border-[3px] !border-white !bg-indigo-600 !shadow-[0_0_0_1px_rgba(15,23,42,0.18)]" />
          <div className="absolute -right-1 text-[10px] font-semibold text-indigo-700" style={{ top: `${((index + 1) / (routerRoutes.length + 1)) * 100}%`, transform: 'translate(100%, -50%)', paddingRight: '7px' }}>{route}</div>
        </Fragment>
      ))}
      {withErrorPort && <>
        <div className="absolute -right-1 text-[10px] font-semibold text-rose-600" style={{ top: 'calc(78% - 6px)', transform: 'translateX(100%)', paddingRight: '7px' }}>error</div>
        <Handle type="source" position={Position.Right} id="error" style={{ top: '78%' }} className="!h-3.5 !w-3.5 !rounded-full !border-[3px] !border-white !bg-rose-600 !shadow-[0_0_0_1px_rgba(15,23,42,0.18)]" />
        <AddNextButton nodeId={id} handleId="error" top="78%" far />
      </>}
      {isCondition && <>
        <div className="absolute -right-1 text-[10px] font-semibold text-emerald-700" style={{ top: 'calc(42% - 6px)', transform: 'translateX(100%)', paddingRight: '7px' }}>true</div>
        <Handle type="source" position={Position.Right} id="true" style={{ top: '42%' }} className="!h-3.5 !w-3.5 !rounded-full !border-[3px] !border-white !bg-emerald-600 !shadow-[0_0_0_1px_rgba(15,23,42,0.18)]" />
        <AddNextButton nodeId={id} handleId="true" top="42%" far />
        <div className="absolute -right-1 text-[10px] font-semibold text-rose-600" style={{ top: 'calc(76% - 6px)', transform: 'translateX(100%)', paddingRight: '7px' }}>false</div>
        <Handle type="source" position={Position.Right} id="false" style={{ top: '76%' }} className="!h-3.5 !w-3.5 !rounded-full !border-[3px] !border-white !bg-rose-600 !shadow-[0_0_0_1px_rgba(15,23,42,0.18)]" />
        <AddNextButton nodeId={id} handleId="false" top="76%" far />
      </>}
      {isApproval && <>
        <div className="absolute -right-1 text-[10px] font-semibold text-emerald-700" style={{ top: 'calc(38% - 6px)', transform: 'translateX(100%)', paddingRight: '7px' }}>approved</div>
        <Handle type="source" position={Position.Right} id="approved" style={{ top: '38%' }} className="!h-3.5 !w-3.5 !rounded-full !border-[3px] !border-white !bg-emerald-600 !shadow-[0_0_0_1px_rgba(15,23,42,0.18)]" />
        <AddNextButton nodeId={id} handleId="approved" top="38%" far />
        <div className="absolute -right-1 text-[10px] font-semibold text-rose-600" style={{ top: 'calc(72% - 6px)', transform: 'translateX(100%)', paddingRight: '7px' }}>rejected</div>
        <Handle type="source" position={Position.Right} id="rejected" style={{ top: '72%' }} className="!h-3.5 !w-3.5 !rounded-full !border-[3px] !border-white !bg-rose-600 !shadow-[0_0_0_1px_rgba(15,23,42,0.18)]" />
        <AddNextButton nodeId={id} handleId="rejected" top="72%" far />
      </>}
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

const PythonNode = memo((props: NodeProps) => (
  <BaseCustomNode {...props} type="python" />
))
PythonNode.displayName = 'PythonNode'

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
const ConvertNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="convert" />)
const FileNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="file" />)
const RespondToWebhookNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="respond_to_webhook" />)
const CalendarEventNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="calendar_event" />)
const GithubNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="github" />)
const McpToolNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="mcp_tool" />)
const SubWorkflowNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="sub_workflow" />)
const WebhookTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="webhook_trigger" />)
const ManualTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="manual_trigger" />)
const ScheduleTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="schedule_trigger" />)
const EventTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="event_trigger" />)
const ConversationTriggerNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="conversation_trigger" />)
const HttpRequestNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="http_request" />)
const GmailSendNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="gmail_send" />)
const SlackMessageNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="slack_message" />)
const WhatsappMessageNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="whatsapp_message" />)
const IntegrationActionNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="integration_action" />)
const OpenAICompletionNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="openai_completion" />)
const RagQueryNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="rag_query" />)
const FormatSocialNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="format_social" />)
const SetVariableNode = memo((props: NodeProps) => <BaseCustomNode {...props} type="set_variable" />)

// ─── Glassmorphic Node (dark-mode showcase card) ────────────────────
const GLASS_ICON_MAP: Record<string, LucideIcon> = {
  FileText, GitMerge: Merge, Save, Send, Table, Filter, CheckCircle,
  Webhook, Clock, Play, Globe, Mail, Database, Bot, Sparkles, Zap, GitBranch,
  Hourglass, ArrowRight, Search, FileEdit, Brain, Code, Puzzle, MessageSquare,
}
const GLASS_PORTS_IN = 'laylaflow-port laylaflow-port !h-3 !w-3 !rounded-full !border-2 !border-cyan-400 !bg-cyan-500/30 !shadow-[0_0_8px_rgba(56,189,248,0.6)] hover:!scale-125 !cursor-crosshair transition-all'
const GLASS_PORTS_OUT = 'laylaflow-port laylaflow-port !h-3 !w-3 !rounded-full !border-2 !border-purple-400 !bg-purple-500/30 !shadow-[0_0_8px_rgba(168,85,247,0.6)] hover:!scale-125 !cursor-crosshair transition-all'
const GlassNode = memo(({ data, selected }: NodeProps) => {
  const d = (data || {}) as Record<string, unknown>
  const category = String(d.glassCategory || 'Node')
  const subtitle = String(d.glassSubtitle || d.label || '')
  const iconName = String(d.glassIcon || 'Zap')
  const variant = String(d.glassVariant || 'gradient')
  const status = String(d.glassStatus || 'pending')
  const Icon = GLASS_ICON_MAP[iconName] || Zap
  const borderStyle = variant === 'cyan'
    ? { border: '1.5px solid #38bdf8', boxShadow: '0 0 12px rgba(56,189,248,0.35), 0 0 24px rgba(56,189,248,0.15)' }
    : { border: '1.5px solid transparent', backgroundImage: 'linear-gradient(135deg, #a855f7, #38bdf8)', backgroundOrigin: 'border-box', backgroundClip: 'padding-box, border-box', boxShadow: '0 0 12px rgba(168,85,247,0.3), 0 0 24px rgba(56,189,248,0.12)' }
  const statusColor = status === 'active' ? '#34d399' : status === 'done' ? '#38bdf8' : '#fbbf24'
  const statusLabel = status === 'active' ? 'Active' : status === 'done' ? 'Done' : 'Pending'
  return (
    <div data-testid="glass-node" className={cn('relative w-[160px] rounded-xl backdrop-blur-[14px] transition-all', selected && 'ring-2 ring-cyan-400/60')} style={{ background: 'rgba(17, 24, 39, 0.75)', ...borderStyle }}>
      <div className="absolute -top-2.5 right-2 flex items-center gap-1 rounded-full border border-slate-600/40 bg-slate-900/80 px-2 py-0.5 text-[8px] font-medium text-slate-300 backdrop-blur-sm"><span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: statusColor, boxShadow: `0 0 4px ${statusColor}` }} />{statusLabel}</div>
      <Handle type="target" position={Position.Left} id="input" className={GLASS_PORTS_IN} />
      <div className="flex flex-col items-center px-3 py-3.5 text-center">
        <div className="mb-1.5 flex h-8 w-8 items-center justify-center rounded-lg" style={{ background: variant === 'cyan' ? 'rgba(56,189,248,0.12)' : 'rgba(168,85,247,0.12)' }}><Icon className="h-4 w-4" style={{ color: variant === 'cyan' ? '#38bdf8' : '#a855f7' }} /></div>
        <p className="canvas-node-copy text-[10px] font-bold uppercase tracking-wide text-white">{category}</p>
        <p className="canvas-node-copy mt-0.5 text-[9px] text-slate-400 leading-tight">{subtitle}</p>
      </div>
      <Handle type="source" position={Position.Right} id="output" className={GLASS_PORTS_OUT} />
    </div>
  )
})
GlassNode.displayName = 'GlassNode'

export const nodeTypes: Record<NodeType, React.ComponentType<NodeProps>> = {
  trigger: TriggerNode,
  action: ActionNode,
  condition: ConditionNode,
  ai_agent: AIAgentNode,
  transform: TransformNode,
  set_variable: SetVariableNode,
  code: CodeNode,
  javascript: JavaScriptNode,
  python: PythonNode,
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
  conversation_trigger: ConversationTriggerNode,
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
  convert: ConvertNode,
  file: FileNode,
  respond_to_webhook: RespondToWebhookNode,
  glass_node: GlassNode,
}
