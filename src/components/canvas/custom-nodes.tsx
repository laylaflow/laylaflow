'use client'

/**
 * Canvas step cards.
 *
 * One small white card per step: a coloured border that says what kind of step it is, an icon tile, a bold name, a
 * status pill, a two-line summary and a box with the step's key setting (model, app, channel, wait...) that opens
 * the settings panel. An AI Agent adds an Add Tool bar; an End step is the plain closing card.
 * Ports sit on the card edges: input on the left, output(s) on the right (branch outputs are labelled), plug-in
 * ports for an AI Agent along the bottom.
 */

import { isStepDisabled } from '@/lib/disabled-steps'
import { readStepNote } from '@/lib/step-notes'
import { Fragment, memo } from 'react'
import { Handle, Position, useNodeConnections, type NodeProps } from '@xyflow/react'
import { type NodeType } from '@/lib/types'
import { getNodeTypeConfig } from '@/lib/node-config'
import { isTriggerNodeType } from '@/lib/canvas-graph'
import { exposesErrorPort } from '@/lib/error-edge'
import { normalizeMemoryRecall, normalizeToolBinding, portsFor, readToolIntegration, SUB_NODE_SOURCE_HANDLE, type AttachmentPort } from '@/lib/sub-nodes'
import { useAppStore } from '@/lib/store'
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
  Terminal,
  Smartphone,
  UserCheck,
  CheckCircle2,
  Plus,
  Pin,
  Ban,
  ChevronDown,
  CalendarDays,
  Users,
  Filter,
  Hash,
  Flag,
  ShieldCheck,
  Network,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { appLogoFor, stepLogo } from '@/lib/app-logos'
import { useNodeExecutionStatus } from './execution-status-badge'
import { cardToneFor, isEndStep, restingStatus, routerRoutes, stepHeaderHeight, STEP_CARD_WIDTH, SUB_CARD_SIZE, TONES, type CardTone, type Pill } from '@/lib/card-design'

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
  FileText,
  Terminal,
  Smartphone,
  UserCheck,
  CheckCircle2,
  ShieldCheck,
  Network,
  Flag,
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
    case 'router': return 'Network'
    case 'iterator': return 'Repeat'
    case 'aggregator': return 'Merge'
    case 'formula': return 'Braces'
    case 'mapper': return 'Wand2'
    case 'human_approval': return 'ShieldCheck'
    case 'integration_action': return 'CheckCircle2'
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
    case 'delay': return 'Clock'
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

// ─── Ports ────────────────────────────────────────────────────────────

/**
 * A round port on the card edge: a filled dot in the step's colour with a white ring. The `laylaflow-port` class gets
 * the live connection check colours (globals.css).
 */
const PORT = 'laylaflow-port !h-[14px] !w-[14px] !rounded-full !border-[3px] !border-white !cursor-crosshair !shadow-[0_0_0_1px_rgba(15,23,42,0.12)] transition-transform hover:!scale-150'

/** Event the editor listens for: add a node after this output port. */
export const ADD_NEXT_EVENT = 'laylaflow:add-next'
/** `at` is where a dragged connection was let go, so the new step lands there instead of beside the source. */
export interface AddNextDetail { nodeId: string; handleId: string; at?: { x: number; y: number } }

/** Quick-add "+" beside an output port that has nothing connected yet. Shown while the card is hovered. */
function AddNextButton({ nodeId, handleId, top }: { nodeId: string; handleId: string; top: string }) {
  const connections = useNodeConnections({ id: nodeId, handleType: 'source', handleId })
  if (connections.length > 0) return null
  return (
    <div className="nodrag nopan absolute z-10 flex -translate-y-1/2 items-center opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100" style={{ top, left: 'calc(100% + 8px)' }}>
      <span aria-hidden className="h-0 w-3 border-t border-dashed border-slate-300" />
      <button
        type="button"
        aria-label="Add the next step"
        title="Add the next step"
        data-testid="add-next"
        onClick={event => {
          event.stopPropagation()
          window.dispatchEvent(new CustomEvent<AddNextDetail>(ADD_NEXT_EVENT, { detail: { nodeId, handleId } }))
        }}
        className="flex h-[18px] w-[18px] items-center justify-center rounded-full border border-slate-300 bg-white text-slate-500 shadow-sm transition-colors hover:border-emerald-500 hover:bg-emerald-500 hover:text-white"
      >
        <Plus className="h-3 w-3" />
      </button>
    </div>
  )
}

/** Event the editor listens for: add a sub-node (for example a Chat Model) and plug it into this port. */
export const ADD_SUBNODE_EVENT = 'laylaflow:add-subnode'
export interface AddSubNodeDetail { nodeId: string; handle: string }

/** Opens the step's settings panel (used by the AI Agent's Add Tool bar). */
export const OPEN_NODE_PROPERTIES_EVENT = 'laylaflow:open-node-properties'

const PLUG_COLOUR: Record<AttachmentPort['accepts'], string> = { chat_model: '#7c3aed', memory: '#3b82f6', tool: '#f59e0b' }

/** One plug-in port on the bottom edge. Its name and a "+" (while empty) show when the card is hovered. */
function PlugPort({ nodeId, port, left, label }: { nodeId: string; port: AttachmentPort; left: string; label: string }) {
  const connections = useNodeConnections({ id: nodeId, handleType: 'target', handleId: port.handle })
  const used = connections.length > 0
  const colour = PLUG_COLOUR[port.accepts]
  return (
    <>
      <Handle
        type="target"
        position={Position.Bottom}
        id={port.handle}
        style={{ left, background: colour }}
        data-testid={`port-${port.handle}`}
        title={`${port.label}${used ? ' connected' : ' not connected'}`}
        className={cn(PORT, !used && '!opacity-0 group-hover:!opacity-100')}
      />
      <span
        className={cn('pointer-events-none absolute -translate-x-1/2 whitespace-nowrap rounded bg-white/90 px-1 text-[9px] font-semibold transition-opacity', used ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')}
        style={{ left, top: 'calc(100% + 8px)', color: used ? colour : '#64748b' }}
        data-testid={`port-label-${port.handle}`}
        data-connected={used ? 'true' : 'false'}
        aria-label={`${port.label} port${used ? ', connected' : ', empty'}`}
      >
        {label}
      </span>
      {!used && (
        <button
          type="button"
          aria-label={`Add a ${port.label}`}
          title={`Add a ${port.label}`}
          data-testid="add-subnode"
          data-port={port.handle}
          onClick={event => { event.stopPropagation(); window.dispatchEvent(new CustomEvent<AddSubNodeDetail>(ADD_SUBNODE_EVENT, { detail: { nodeId, handle: port.handle } })) }}
          className="nodrag nopan absolute z-10 flex h-4 w-4 -translate-x-1/2 items-center justify-center rounded-full border bg-white opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus:opacity-100"
          style={{ left, top: 'calc(100% + 22px)', borderColor: colour, color: colour }}
        >
          <Plus className="h-2.5 w-2.5" />
        </button>
      )}
    </>
  )
}

/**
 * The bottom ports of a step that takes plug-ins. Model and Memory are always there; Tool ports appear one at a
 * time: every Tool port in use, plus one empty Tool port to add the next (until the limit).
 */
function PlugPorts({ nodeId, type }: { nodeId: string; type: string }) {
  const ports = portsFor(type)
  const toolPorts = ports.filter(port => port.accepts === 'tool')
  const usedHandles = useNodeConnections({ id: nodeId, handleType: 'target' }).map(connection => connection.targetHandle)
  const usedTools = toolPorts.filter(port => usedHandles.includes(port.handle))
  const nextTool = toolPorts.find(port => !usedHandles.includes(port.handle))
  // Plugged-in ports always show; the free Model, Memory and Tool ports appear when the pointer is over the card, so the
  // card stays as clean as the reference while any app, agent or workflow can still be connected.
  const visible = [
    ...ports.filter(port => port.accepts !== 'tool'),
    ...usedTools,
    ...(nextTool ? [nextTool] : []),
  ]
  return (
    <>
      {visible.map((port, index) => {
        const left = `${((index + 1) / (visible.length + 1)) * 100}%`
        const label = port.accepts === 'chat_model' ? 'Model' : port.accepts === 'memory' ? 'Memory' : usedHandles.includes(port.handle) ? `Tool ${usedTools.indexOf(port) + 1}` : 'Tool'
        return <PlugPort key={port.handle} nodeId={nodeId} port={port} left={left} label={label} />
      })}
    </>
  )
}

// ─── Shared card parts ───────────────────────────────────────────────

function StatusPill({ pill, state }: { pill: Pill; state: string }) {
  return (
    <span
      data-testid="node-status-dot"
      data-state={state}
      aria-label={pill.label}
      title={pill.label}
      className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-[1px] text-[10px] font-semibold leading-[16px]"
      style={{ color: pill.ink, background: pill.fill }}
    >
      {pill.label}
      <span className={cn('h-1.5 w-1.5 rounded-full', pill.pulse && 'animate-pulse')} style={{ background: pill.ink }} />
    </span>
  )
}

function cardShadow(border: string, selected?: boolean): string {
  return selected
    ? `0 0 0 3px ${border}40, 0 10px 24px -8px ${border}66`
    : `0 8px 20px -10px ${border}55, 0 1px 2px rgba(15,23,42,0.05)`
}

// ─── Plug-in cards (hang under an AI Agent) ──────────────────────────

function PlugCard({ testId, tone, icon: Icon, title, subtitle, selected, subtitleTestId }: { testId: string; tone: CardTone; icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; title: string; subtitle: string; selected?: boolean; subtitleTestId?: string }) {
  const colours = TONES[tone]
  return (
    <div
      data-testid={testId}
      className="relative flex items-center gap-2 rounded-xl border-2 bg-white px-2.5 py-2"
      style={{ width: SUB_CARD_SIZE.width, minHeight: SUB_CARD_SIZE.height, borderColor: colours.border, boxShadow: cardShadow(colours.border, selected) }}
    >
      <Handle type="source" position={Position.Top} id={SUB_NODE_SOURCE_HANDLE} style={{ background: colours.solid }} className={PORT} />
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" style={{ background: colours.solid }}>
        <Icon className="h-4 w-4 text-white" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12px] font-bold leading-tight text-slate-900">{title}</span>
        <span className="block truncate text-[10px] leading-tight text-slate-500" data-testid={subtitleTestId}>{subtitle}</span>
      </span>
    </div>
  )
}

const ChatModelNode = memo(({ data, selected }: NodeProps) => {
  const provider = String(data.provider || 'openai')
  const model = String(data.model || '')
  return <PlugCard testId="chat-model-node" tone="ai" icon={Brain} title={String(data.label || 'Chat Model')} subtitle={`${provider}${model ? ` · ${model}` : ''}`} selected={selected} />
})
ChatModelNode.displayName = 'ChatModelNode'

const MEMORY_SCOPE_TEXT: Record<string, string> = { both: 'org + project notes', org: 'org notes', project: 'project notes' }
const MemoryNode = memo(({ data, selected }: NodeProps) => {
  const settings = normalizeMemoryRecall(data)
  return <PlugCard testId="memory-node" tone="flow" icon={Database} title={String(data.label || 'Memory')} subtitle={`${MEMORY_SCOPE_TEXT[settings.scopes]} · up to ${settings.limit}`} selected={selected} />
})
MemoryNode.displayName = 'MemoryNode'

const ToolNode = memo(({ data, selected }: NodeProps) => {
  const binding = normalizeToolBinding(data)
  const credentials = useAppStore(state => state.credentials)
  const credential = binding ? credentials.find(item => item.id === binding.credentialId) : undefined
  const summary = !binding
    ? (readToolIntegration(data) ? `connect ${readToolIntegration(data)}` : 'choose a credential')
    : `${credential ? credential.integrationId : 'app'} · ${binding.proposals ? 'read + propose' : 'read only'}`
  return <PlugCard testId="tool-node" tone="data" icon={Wrench} title={String(data.label || 'Tool')} subtitle={summary} selected={selected} subtitleTestId="tool-node-summary" />
})
ToolNode.displayName = 'ToolNode'

// ─── Step card ────────────────────────────────────────────────────────

const RUN_STATUS: Record<string, Pill> = {
  success: { label: 'Done', ink: '#15803d', fill: '#dcfce7' },
  error: { label: 'Failed', ink: '#be123c', fill: '#ffe4e6' },
  running: { label: 'Running', ink: '#ea580c', fill: '#ffedd5', pulse: true },
  waiting: { label: 'Waiting', ink: '#ea580c', fill: '#ffedd5' },
  skipped: { label: 'Skipped', ink: '#475569', fill: '#f1f5f9' },
  pending: { label: 'Pending', ink: '#475569', fill: '#f1f5f9' },
  timeout: { label: 'Timed out', ink: '#c2410c', fill: '#ffedd5' },
}

interface Output { handle: string; name: string; colour: string }

// ─── Setting box ──────────────────────────────────────────────────────

type IconComp = React.ComponentType<{ className?: string; style?: React.CSSProperties }>
interface CardSetting { text: string; icon?: IconComp; logo?: string | null; lead?: string }

/** App names whose plain title-case reads wrong. */
const APP_NAMES: Record<string, string> = { twitter: 'X (Twitter)', x: 'X (Twitter)', linkedin: 'LinkedIn', github: 'GitHub', hubspot: 'HubSpot', openai: 'OpenAI', youtube: 'YouTube', whatsapp: 'WhatsApp', clickup: 'ClickUp', google_sheets: 'Google Sheets', google_calendar: 'Google Calendar', google_drive: 'Google Drive', microsoft_teams: 'Microsoft Teams' }

function appName(key: unknown): string {
  const clean = String(key ?? '').trim().toLowerCase().replace(/_extra$/, '')
  if (!clean) return ''
  return APP_NAMES[clean] ?? clean.split(/[_\s-]+/).map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

function durationText(data: Record<string, unknown>): string {
  const raw = data.duration ?? data.seconds
  const value = Number(raw)
  if (raw === undefined || raw === null || raw === '' || !Number.isFinite(value)) return 'Set how long'
  const unit = String(data.unit || (data.seconds !== undefined ? 's' : 'ms'))
  const seconds = unit === 'ms' ? value / 1000 : unit === 'm' || unit === 'min' || unit === 'minutes' ? value * 60 : unit === 'h' || unit === 'hours' ? value * 3600 : value
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`
  if (seconds >= 3600 && seconds % 3600 === 0) return plural(seconds / 3600, 'hour')
  if (seconds >= 60 && seconds % 60 === 0) return plural(seconds / 60, 'minute')
  return plural(Math.round(seconds * 10) / 10, 'second')
}

/** The key setting a card shows in its box: the model, the app, the channel, the wait... Null for steps without one. */
function cardSetting(type: string, data: Record<string, unknown>, preview: string): CardSetting | null {
  if (isEndStep(type)) return null
  switch (type) {
    case 'schedule_trigger': return { text: 'Schedule Trigger', icon: CalendarDays }
    case 'webhook_trigger': return { text: 'Webhook', icon: Webhook }
    case 'manual_trigger': return { text: 'Manual start', icon: Play }
    case 'trigger': return { text: preview || 'Trigger', icon: Zap }
    case 'conversation_trigger': return { text: String(data.channel || 'Choose a channel'), icon: MessageSquare }
    case 'event_trigger': return data.integration ? { text: appName(data.integration), logo: appLogoFor(data.integration) } : { text: 'Choose an app', icon: Plug }
    case 'ai_agent':
    case 'openai_completion': {
      const model = String(data.model || '')
      return { text: model || 'Choose a model', logo: /^(gpt|o\d|chatgpt)/i.test(model) || data.provider === 'openai' ? appLogoFor('openai') : null, icon: Brain }
    }
    case 'human_approval': return { text: String(data.approvers || 'Choose who approves'), icon: Users }
    case 'manual_handoff': return { text: String(data.assignee || data.action || 'Choose who takes over'), icon: Users }
    case 'integration_action': return data.integration ? { text: appName(data.integration), logo: appLogoFor(data.integration) } : { text: 'Choose an app', icon: Plug }
    case 'gmail_send': return { text: 'Gmail', logo: appLogoFor('gmail') }
    case 'slack_message': return { text: String(data.channel || 'channel').replace(/^#/, ''), icon: Hash }
    case 'whatsapp_message': return { text: String(data.to || 'Choose a recipient'), icon: Smartphone }
    case 'condition': return { text: String(data.condition || 'Set a condition'), icon: Filter, lead: 'If' }
    case 'router': return { text: routerRoutes(data)[0] || 'Set the routes', icon: Filter, lead: 'If' }
    case 'delay':
    case 'wait': return { text: durationText(data) }
    default: {
      const logo = stepLogo(type, data)
      if (logo && type !== 'http_request') return { text: preview || appName(type), logo }
      return preview ? { text: preview, icon: ICON_MAP[getNodeIconName(type)] ?? Puzzle } : null
    }
  }
}

/** The white box under the title, as in a select: an icon or app logo, the setting and a chevron. Opens the settings. */
function SettingBox({ nodeId, setting }: { nodeId: string; setting: CardSetting }) {
  const Icon = setting.icon
  return (
    <button
      type="button"
      onClick={event => { event.stopPropagation(); window.dispatchEvent(new CustomEvent(OPEN_NODE_PROPERTIES_EVENT, { detail: { nodeId } })) }}
      title={`${setting.lead ? `${setting.lead} ` : ''}${setting.text} (open settings)`}
      aria-label={`Settings: ${setting.lead ? `${setting.lead} ` : ''}${setting.text}`}
      data-testid="step-setting"
      className="nodrag nopan flex h-9 w-full items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 text-left shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-colors hover:border-slate-300 hover:bg-slate-50"
    >
      {setting.logo
        ? <img src={setting.logo} alt="" draggable={false} className="h-[18px] w-[18px] shrink-0 object-contain" />
        : Icon ? <Icon className="h-[18px] w-[18px] shrink-0 text-slate-700" /> : null}
      {setting.lead && <span className="shrink-0 text-[12.5px] font-medium text-slate-700">{setting.lead}</span>}
      <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-slate-800">{setting.text}</span>
      <ChevronDown className="h-4 w-4 shrink-0 text-slate-600" />
    </button>
  )
}

function StepCard({ data, selected, type, id }: NodeProps & { type: string }) {
  const config = getNodeTypeConfig(type)
  const record = data as Record<string, unknown>
  const label = (data.label as string) || config?.label || 'Step'
  const isEnd = isEndStep(type)
  const preview = getNodePreview(type, data as CustomNodeData)
  // The summary under the name says what the step is for; its key setting has its own box below.
  const ownDescription = typeof data.description === 'string' ? data.description.trim() : ''
  const subtitle = ownDescription || (isEnd ? 'Workflow completed' : config?.description || type.replace(/_/g, ' '))
  const setting = cardSetting(type, record, preview)
  // Every trigger shows the lightning tile; what starts it (schedule, webhook, app event) is in the box below.
  const iconName = isEnd ? 'Flag' : isTriggerNodeType(type) ? 'Zap' : getNodeIconName(type, config?.icon)
  // Chat steps show their app logo as the tile (the box shows the channel); other steps keep a coloured tile.
  const tileLogo = type === 'slack_message' || type === 'whatsapp_message' ? stepLogo(type, record) : null
  const tone = TONES[cardToneFor(type, record)]
  const disabled = isStepDisabled({ type, data: record })
  const executionStatus = useNodeExecutionStatus(id)
  const pill: Pill = disabled ? { label: 'Off', ink: '#64748b', fill: '#f1f5f9' } : (executionStatus && RUN_STATUS[executionStatus]) || restingStatus(type, record)
  const note = readStepNote(data)
  const pinned = Boolean(data.pinned || data.pinnedOutput) && typeof (data.pinned ?? data.pinnedOutput) === 'object'
  const deterministic = Boolean(data.deterministicOutput) && typeof data.deterministicOutput === 'object'
  const withErrorPort = !isEnd && exposesErrorPort(type, record)
  const hasPlugs = portsFor(type).length > 0
  const border = disabled ? '#cbd5e1' : tone.border
  // Add Tool plugs a new Tool card into the next free Tool port; when every Tool port is used it opens the settings.
  const pluggedHandles = useNodeConnections({ id, handleType: 'target' }).map(connection => connection.targetHandle)
  const sourceHandlesUsed = useNodeConnections({ id, handleType: 'source' }).map(connection => connection.sourceHandle)
  const freeToolPort = portsFor(type).find(port => port.accepts === 'tool' && !pluggedHandles.includes(port.handle))

  // Branch outputs are told apart by colour (green goes on, red goes back or stops); each port names itself on hover.
  const outputs: Output[] = type === 'condition'
    ? [{ handle: 'true', name: 'Yes', colour: '#16a34a' }, { handle: 'false', name: 'No', colour: '#dc2626' }]
    : type === 'human_approval'
      ? [{ handle: 'approved', name: 'Approved', colour: '#16a34a' }, { handle: 'rejected', name: 'Rejected', colour: '#dc2626' }]
      : type === 'router'
        ? routerRoutes(record).map(route => ({ handle: route, name: route, colour: tone.solid }))
        : isEnd ? [] : [{ handle: 'source-1', name: 'Next', colour: tone.solid }]
  if (withErrorPort) outputs.push({ handle: 'error', name: 'Error', colour: '#f59e0b' })
  const headerHeight = stepHeaderHeight(Math.max(1, outputs.length))
  // Ports sit beside the header (name and summary), spread evenly, in the order the branches read.
  const topOf = (index: number) => `${((index + 1) / (outputs.length + 1)) * headerHeight}px`

  return (
    <div
      data-testid="workflow-node-card"
      data-node-type={type}
      data-disabled-step={disabled ? 'true' : undefined}
      className={cn('group relative rounded-[18px] border-2 transition-shadow', isEnd ? 'bg-slate-50' : 'bg-white', disabled && 'opacity-60')}
      style={{ width: STEP_CARD_WIDTH, borderColor: border, boxShadow: cardShadow(border, selected) }}
    >
      {!isTriggerNodeType(type) && <Handle type="target" position={Position.Left} id="target-1" style={{ background: tone.solid, top: type === 'merge' ? headerHeight / 3 : headerHeight / 2 }} className={PORT} title="Input" />}
      {type === 'merge' && <Handle type="target" position={Position.Left} id="target-2" style={{ background: tone.solid, top: (headerHeight * 2) / 3 }} className={PORT} title="Second input" />}

      <div className="flex items-start gap-3 px-3 pt-3 pb-2" style={{ minHeight: headerHeight }}>
        <span
          className={cn('flex h-11 w-11 shrink-0 items-center justify-center rounded-xl', tileLogo && 'border border-slate-200 bg-white')}
          style={tileLogo ? undefined : { background: disabled ? '#94a3b8' : `linear-gradient(145deg, ${tone.solid}, ${tone.ink})`, boxShadow: `0 6px 14px -6px ${tone.solid}aa` }}
        >
          {tileLogo
            ? <img src={tileLogo} alt="" data-testid="step-logo" draggable={false} className="h-7 w-7 object-contain" />
            : <NodeIcon name={iconName} className="h-[22px] w-[22px] text-white" />}
        </span>
        <span className="min-w-0 flex-1 pt-0.5">
          <span className="flex items-center gap-1.5">
            <span title={label} className={cn('min-w-0 flex-1 truncate text-[15px] font-bold leading-5 tracking-[-0.01em] text-slate-900', disabled && 'text-slate-400 line-through')}>{label}</span>
            <StatusPill pill={pill} state={disabled ? 'off' : executionStatus ?? 'ready'} />
          </span>
          <span title={subtitle} className="mt-1 line-clamp-2 break-words text-[12px] leading-[16px] text-slate-600">{subtitle}</span>
        </span>
      </div>

      {setting && <div className="px-3 pb-2.5"><SettingBox nodeId={id} setting={setting} /></div>}

      {type === 'ai_agent' && (
        <div className="-mt-1 px-3 pb-3">
          <button
            type="button"
            onClick={event => {
              event.stopPropagation()
              if (freeToolPort) window.dispatchEvent(new CustomEvent<AddSubNodeDetail>(ADD_SUBNODE_EVENT, { detail: { nodeId: id, handle: freeToolPort.handle } }))
              else window.dispatchEvent(new CustomEvent(OPEN_NODE_PROPERTIES_EVENT, { detail: { nodeId: id } }))
            }}
            title={freeToolPort ? 'Plug a tool (an app, an agent or a workflow) into this AI Agent' : 'Every tool port is in use: open the settings to manage tools'}
            className="nodrag nopan flex h-[26px] w-full items-center justify-center gap-1.5 rounded-lg bg-violet-100 text-[12.5px] font-semibold text-violet-700 transition-colors hover:bg-violet-200"
            aria-label="Add a tool to this AI Agent"
            data-testid="ai-add-tool"
          >
            <Wrench className="h-3.5 w-3.5" /> Add Tool
          </button>
        </div>
      )}

      {outputs.map((output, index) => (
        <Fragment key={output.handle}>
          <Handle type="source" position={Position.Right} id={output.handle} style={{ top: topOf(index), background: output.colour }} className={PORT} title={output.name} aria-label={`${output.name} output`} data-testid={`output-port-${output.handle}`} />
          <AddNextButton nodeId={id} handleId={output.handle} top={topOf(index)} />
        </Fragment>
      ))}

      {/* Second way in and out, as in the reference design: a step can hand over from its bottom dot and receive at its top dot (a branch dropping to the next row). Drawn once connected, or on hover. */}
      {!isTriggerNodeType(type) && type !== 'merge' && (
        <Handle type="target" position={Position.Top} id="target-2" style={{ background: tone.solid, left: '50%' }} className={cn(PORT, !pluggedHandles.includes('target-2') && '!opacity-0 group-hover:!opacity-100')} title="Input from above" data-testid="input-port-top" />
      )}
      {type === 'ai_agent' && (
        <Handle type="source" position={Position.Bottom} id="source-2" style={{ background: tone.solid, left: '50%' }} className={cn(PORT, !sourceHandlesUsed.includes('source-2') && '!opacity-0 group-hover:!opacity-100')} title="Result, from below" data-testid="output-port-source-2" />
      )}

      {hasPlugs && !isEnd && <PlugPorts nodeId={id} type={type} />}

      {note && (
        <div className={cn('absolute left-1/2 w-[200px] -translate-x-1/2 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-center text-[10px] italic leading-snug text-amber-800', hasPlugs ? 'top-[calc(100%+2.75rem)]' : 'top-[calc(100%+0.5rem)]')} data-testid="step-note">
          <span className="line-clamp-2">{note}</span>
        </div>
      )}
      {disabled && <span data-testid="node-disabled-mark" title="Disabled: skipped when the workflow runs" className="absolute -top-2 -left-2 rounded-full border border-slate-200 bg-white p-0.5 text-slate-500"><Ban className="h-3 w-3" /></span>}
      {pinned && <span data-testid="node-pin-mark" title="Output pinned: later steps are tested against it" className="absolute -bottom-2 -left-2 rounded-full bg-cyan-100 p-1 text-cyan-700"><Pin className="h-2.5 w-2.5" /></span>}
      {deterministic && <span data-testid="node-deterministic-mark" title="Deterministic: this step returns its pinned answer without calling the model" className="absolute -bottom-2 left-4 rounded-full bg-violet-100 p-1 text-violet-700"><Zap className="h-2.5 w-2.5" /></span>}
    </div>
  )
}
// ─── Registry ─────────────────────────────────────────────────────────

/** One memoised card component per step type, so React Flow can look them up by type. */
function cardFor(type: string): React.ComponentType<NodeProps> {
  const Card = memo((props: NodeProps) => <StepCard {...props} type={type} />)
  Card.displayName = `${type}Card`
  return Card
}

const TriggerNode = cardFor('trigger')
const ActionNode = cardFor('action')
const ConditionNode = cardFor('condition')
const AIAgentNode = cardFor('ai_agent')
const TransformNode = cardFor('transform')
const SetVariableNode = cardFor('set_variable')
const CodeNode = cardFor('code')
const JavaScriptNode = cardFor('javascript')
const PythonNode = cardFor('python')
const LoopNode = cardFor('loop')
const WaitNode = cardFor('wait')
const MergeNode = cardFor('merge')
const DelayNode = cardFor('delay')
const HttpRequestNode = cardFor('http_request')
const SubWorkflowNode = cardFor('sub_workflow')
const WebhookTriggerNode = cardFor('webhook_trigger')
const ManualTriggerNode = cardFor('manual_trigger')
const ScheduleTriggerNode = cardFor('schedule_trigger')
const EventTriggerNode = cardFor('event_trigger')
const ConversationTriggerNode = cardFor('conversation_trigger')
const SlackMessageNode = cardFor('slack_message')
const WhatsappMessageNode = cardFor('whatsapp_message')
const IntegrationActionNode = cardFor('integration_action')
const OpenAICompletionNode = cardFor('openai_completion')
const RagQueryNode = cardFor('rag_query')
const FormatSocialNode = cardFor('format_social')
const GmailSendNode = cardFor('gmail_send')
const RouterNode = cardFor('router')
const IteratorNode = cardFor('iterator')
const AggregatorNode = cardFor('aggregator')
const FormulaNode = cardFor('formula')
const MapperNode = cardFor('mapper')
const HumanApprovalNode = cardFor('human_approval')
const ManualHandoffNode = cardFor('manual_handoff')
const CustomConnectorNode = cardFor('custom_connector')
const McpToolNode = cardFor('mcp_tool')
const SpreadsheetNode = cardFor('spreadsheet')
const GithubNode = cardFor('github')
const CalendarEventNode = cardFor('calendar_event')
const ZendeskTicketNode = cardFor('zendesk_ticket')
const FreshdeskTicketNode = cardFor('freshdesk_ticket')
const HelpScoutConversationNode = cardFor('helpscout_conversation')
const DataStoreNode = cardFor('data_store')
const ConvertNode = cardFor('convert')
const FileNode = cardFor('file')
const RespondToWebhookNode = cardFor('respond_to_webhook')
const GlassNode = cardFor('glass_node')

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
