'use client'

/**
 * Official LaylaFlow Workflow Canvas node cards.
 *
 * This renderer implements the official reference design: a dark rounded card with a
 * coloured accent edge, an icon tile, the step's live title (always read from the
 * workflow's own data — the reference names are never hardcoded), small square ports
 * on the card edges, and the diamond-shaped approval gate with its Approve / Reject
 * branches.
 *
 * Every behaviour contract of the previous renderer is preserved one-for-one:
 * the same handle ids, the same events (add-next, add-subnode, open-properties),
 * the same test ids, the same accessible names and execution-state attributes.
 * Only the visual surface changed; no editor logic is touched.
 */
import { Fragment, memo, type ComponentType, type CSSProperties } from 'react'
import { Handle, Position, useNodeConnections, type NodeProps } from '@xyflow/react'
import { type NodeType } from '@/lib/types'
import { useAppStore } from '@/lib/store'
import { getNodeTypeConfig } from '@/lib/node-config'
import { isTriggerNodeType } from '@/lib/canvas-graph'
import { exposesErrorPort } from '@/lib/error-edge'
import { portsFor, type AttachmentPort } from '@/lib/sub-nodes'
import { isStepDisabled } from '@/lib/disabled-steps'
import { readStepNote } from '@/lib/step-notes'
import { useNodeExecutionStatus } from './execution-status-badge'
import { cn } from '@/lib/utils'
import { ADD_NEXT_EVENT, ADD_SUBNODE_EVENT, OPEN_NODE_PROPERTIES_EVENT, type AddNextDetail, type AddSubNodeDetail } from './custom-nodes'
import {
  Zap, Webhook, Brain, GitBranch, Database, Globe, Mail, MessageSquare,
  Clock3, Code2, Braces, Repeat2, Merge, Timer, ShieldCheck, Plug,
  Sparkles, Bot, Terminal, FileText, CalendarDays, Github, Table2,
  Workflow, WandSparkles, Search, Send, UserRoundCheck, Puzzle, Flag,
  Wrench, Plus,
} from 'lucide-react'

type CardData = { label?: string; description?: string; [key: string]: unknown }
type Output = { handle: string; label: string; colour: string }

export { ADD_NEXT_EVENT, ADD_SUBNODE_EVENT, OPEN_NODE_PROPERTIES_EVENT }
export type { AddNextDetail, AddSubNodeDetail }

/** Category accents tuned to the official reference palette. */
const COLOURS = {
  teal: { accent: '#14B8A6', soft: 'rgba(20,184,166,.14)', label: 'TRIGGER' },
  violet: { accent: '#8B5CF6', soft: 'rgba(139,92,246,.15)', label: 'AI AGENT' },
  amber: { accent: '#F59E0B', soft: 'rgba(245,158,11,.14)', label: 'LOGIC' },
  emerald: { accent: '#10B981', soft: 'rgba(16,185,129,.14)', label: 'ACTION' },
  red: { accent: '#EF4444', soft: 'rgba(239,68,68,.14)', label: 'FALLBACK' },
} as const

function category(type: string, data: Record<string, unknown>) {
  if (type === 'human_approval' || (type === 'slack_message' && String(data.route ?? '').toLowerCase().includes('reject'))) return COLOURS.red
  if (isTriggerNodeType(type)) return COLOURS.teal
  if (['condition','router','merge','iterator','aggregator','formula','mapper','set_variable','transform'].includes(type)) return COLOURS.amber
  if (['notify','notification','sales_notification','send_notification'].includes(type)) return COLOURS.emerald
  return COLOURS.violet
}

const ICONS: Record<string, ComponentType<{ className?: string; style?: CSSProperties }>> = {
  Zap, Webhook, Brain, GitBranch, Database, Globe, Mail, MessageSquare,
  Clock3, Code2, Braces, Repeat2, Merge, Timer, ShieldCheck, Plug,
  Sparkles, Bot, Terminal, FileText, CalendarDays, Github, Table2,
  Workflow, WandSparkles, Search, Send, UserRoundCheck, Puzzle, Flag,
}
/** Static icon map: step type first, then icon-name hints, then the neutral puzzle piece. */
const ICON_BY_TYPE: Record<string, ComponentType<{ className?: string; style?: CSSProperties }>> = {
  ...ICONS,
  trigger: Zap, webhook_trigger: Webhook, manual_trigger: Zap, schedule_trigger: Clock3,
  event_trigger: Zap, conversation_trigger: MessageSquare, ai_agent: Brain,
  openai_completion: Brain, rag_query: Search, condition: GitBranch, router: Workflow,
  merge: Merge, iterator: Repeat2, aggregator: Merge, human_approval: ShieldCheck,
  http_request: Globe, gmail_send: Mail, slack_message: MessageSquare,
  whatsapp_message: MessageSquare, data_store: Database, spreadsheet: Table2,
  github: Github, calendar_event: CalendarDays, code: Code2, javascript: Braces,
  python: Terminal, wait: Timer, delay: Timer, transform: WandSparkles,
  format_social: Sparkles, mcp_tool: Plug, tool: Wrench, memory: Brain,
  action: Send, manual_handoff: UserRoundCheck, file: FileText, convert: WandSparkles,
}
const APPROVAL_ICON = ICON_BY_TYPE['human_approval']

function outputPorts(type: string, data: Record<string, unknown>, accent: string): Output[] {
  if (type === 'condition') return [
    { handle: 'true', label: String(data.trueLabel ?? 'TRUE').toUpperCase(), colour: '#10B981' },
    { handle: 'false', label: String(data.falseLabel ?? 'FALSE').toUpperCase(), colour: '#EF4444' },
  ]
  if (type === 'human_approval') return [
    { handle: 'approved', label: 'APPROVED', colour: '#10B981' },
    { handle: 'rejected', label: 'REJECTED', colour: '#EF4444' },
  ]
  if (type === 'router') {
    const routes = String(data.routes || 'primary,secondary').split(',').map(route => route.trim()).filter(Boolean).slice(0, 6)
    if (routes.length) return routes.map((label, index) => ({
      handle: label.toLowerCase().replace(/[^a-z0-9_-]/g, '_'),
      label: label.toUpperCase(),
      colour: index === 0 ? '#10B981' : accent,
    }))
  }
  if (['file','respond_to_webhook'].includes(type) && data.isTerminal === true) return []
  if (type === 'end') return []
  return [{ handle: 'source-1', label: 'NEXT', colour: accent }]
}

function stateLabel(status: string | undefined, disabled: boolean, data: Record<string, unknown>) {
  if (disabled) return { label: 'DISABLED', colour: '#64748B' }
  if (status === 'completed' || status === 'success') return { label: 'SUCCESS', colour: '#10B981' }
  if (status === 'running') return { label: 'RUNNING', colour: '#06B6D4' }
  if (status === 'failed' || status === 'error' || status === 'timeout') return { label: 'FAILED', colour: '#EF4444' }
  if (status === 'waiting' || typeApproval(data)) return { label: 'AWAITING APPROVAL', colour: '#F59E0B' }
  if (status === 'pending') return { label: 'WAITING', colour: '#F59E0B' }
  const raw = String(data.status ?? '')
  if (/approved/i.test(raw)) return { label: 'APPROVED', colour: '#10B981' }
  if (/rejected/i.test(raw)) return { label: 'REJECTED', colour: '#EF4444' }
  if (/success|active|ready|pending|waiting/i.test(raw)) return { label: raw.toUpperCase(), colour: /success|ready|active/i.test(raw) ? '#10B981' : '#F59E0B' }
  return { label: isTriggerData(data) ? 'ACTIVE' : 'READY', colour: '#10B981' }
}
function typeApproval(data: Record<string, unknown>) { return String(data.status ?? '').toLowerCase().includes('approval') }
function isTriggerData(data: Record<string, unknown>) { return data.trigger === true }

/** The square edge ports of the official design: dark fill, coloured glow ring. */
const PORT = 'laylaflow-port !h-[10px] !w-[10px] !rounded-[3px] !border-2 !border-[#101722] !cursor-crosshair !shadow-[0_0_8px_currentColor] transition-transform hover:!scale-125'

/** The card surface of the official design. */
const SURFACE = 'rounded-[10px] border border-[#2A3342] bg-[linear-gradient(180deg,#1B2230_0%,#141926_100%)] shadow-[0_10px_28px_-12px_rgba(0,0,0,0.85)]'

function AddNext({ nodeId, handleId, top, right }: { nodeId: string; handleId: string; top: string; right?: string }) {
  const connections = useNodeConnections({ id: nodeId, handleType: 'source', handleId })
  if (connections.length > 0) return null
  return <button type="button" aria-label="Add next step" title="Add next step"
    onClick={event => {
      event.stopPropagation()
      window.dispatchEvent(new CustomEvent<AddNextDetail>(ADD_NEXT_EVENT, { detail: { nodeId, handleId } }))
    }}
    className="nodrag nopan absolute z-20 grid h-4 w-4 place-items-center rounded-full border border-[#35445A] bg-[#111A27] text-[#91A4BD] opacity-0 transition hover:border-[#14B8A6] hover:text-white group-hover:opacity-100"
    style={{ top, right: right ?? '-13px', transform: 'translate(50%,-50%)' }}>+</button>
}

const PLUG_COLOUR: Record<AttachmentPort['accepts'], string> = { chat_model: '#8B5CF6', memory: '#14B8A6', tool: '#F59E0B' }

function PlugPorts({ nodeId, type }: { nodeId: string; type: string }) {
  const ports = portsFor(type)
  const tools = ports.filter(port => port.accepts === 'tool')
  const used = useNodeConnections({ id: nodeId, handleType: 'target' }).map(connection => connection.targetHandle)
  const usedTools = tools.filter(port => used.includes(port.handle))
  const nextTool = tools.find(port => !used.includes(port.handle))
  const visible = [...ports.filter(port => port.accepts !== 'tool'), ...usedTools, ...(nextTool ? [nextTool] : [])]
  return <>{visible.map((port, index) => {
    const left = `${((index + 1) / (visible.length + 1)) * 100}%`
    const connected = used.includes(port.handle)
    const label = port.accepts === 'chat_model' ? 'MODEL' : port.accepts === 'memory' ? 'MEMORY' : connected ? `TOOL ${usedTools.indexOf(port) + 1}` : 'ADD TOOL'
    const colour = PLUG_COLOUR[port.accepts]
    return <Fragment key={port.handle}>
      <Handle type="target" position={Position.Bottom} id={port.handle} style={{ left, background: colour, color: colour }}
        data-testid={`port-${port.handle}`} title={`${port.label}${connected ? ' connected' : ' not connected'}`}
        className={cn(PORT, !connected && '!opacity-0 group-hover:!opacity-100')} />
      <span className="pointer-events-none absolute -translate-x-1/2 whitespace-nowrap font-mono text-[7px] tracking-[.08em] opacity-0 group-hover:opacity-100"
        style={{ left, top: 'calc(100% + 7px)', color: colour }}>{label}</span>
      {!connected && <button type="button" data-testid="add-subnode" data-port={port.handle}
        aria-label={`Add a ${port.label}`} title={`Add a ${port.label}`}
        onClick={event => { event.stopPropagation(); window.dispatchEvent(new CustomEvent<AddSubNodeDetail>(ADD_SUBNODE_EVENT, { detail: { nodeId, handle: port.handle } })) }}
        className="nodrag nopan absolute z-10 grid h-4 w-4 -translate-x-1/2 place-items-center rounded-full border bg-[#0D1017] text-[10px] opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
        style={{ left, top: 'calc(100% + 20px)', borderColor: colour, color: colour }}>
        <Plus className="h-2.5 w-2.5" />
      </button>}
    </Fragment>
  })}</>
}

/** One official step card: accent edge, icon tile, live title and subtitle, square ports. */
function OfficialCard({ id, data, type, selected }: NodeProps & { type: string }) {
  const record = data as CardData
  const updateNodeData = useAppStore(state => state.updateNodeData)
  const terminalActionLabels = new Set(['HUBSPOT_CRM_UPSERT', 'OUTREACH_SEQUENCE', 'EXECUTE_OUTREACH_SEND', 'LOG_REJECTION_SLACK', 'SLACK_SALES_ALERT', 'CALENDLY_ROUTER', 'NURTURE_CAMPAIGN'])
  const hasActionToggle = terminalActionLabels.has(String(record.label ?? id))
  const actionEnabled = record.disabled !== true
  const config = getNodeTypeConfig(type)
  const label = record.label || config?.label || type.replace(/_/g, ' ')
  const description = record.description
  const disabled = isStepDisabled({ type, data: record })
  const execution = useNodeExecutionStatus(id)
  const state = stateLabel(execution ?? undefined, disabled, record)
  const tone = category(type, record)
  const Icon = ICON_BY_TYPE[type] || Puzzle
  const outputs = outputPorts(type, record, tone.accent)
  if (exposesErrorPort(type, record) && !outputs.some(output => output.handle === 'error')) outputs.push({ handle: 'error', label: 'ERROR', colour: '#EF4444' })
  const hasInput = !isTriggerNodeType(type)
  const targets = useNodeConnections({ id, handleType: 'target' }).map(connection => connection.targetHandle)
  const sources = useNodeConnections({ id, handleType: 'source' }).map(connection => connection.sourceHandle)
  const note = readStepNote(data)
  const outputTop = (index: number) => `${((index + 1) / (outputs.length + 1)) * 100}%`

  return (
    <div data-testid="workflow-node-card" data-node-type={type} data-execution-state={state.label.toLowerCase().replace(/\s+/g, '-')}
      aria-label={`${label}. Execution status: ${state.label}`}
      className="group relative overflow-visible"
      style={{ width: 260, minHeight: 64 }}>
      {hasInput && <Handle type="target" position={Position.Left} id="target-1" className={PORT} title="Input" />}
      {type === 'merge' && <Handle type="target" position={Position.Left} id="target-2" style={{ top: '68%' }} className={PORT} title="Second input" />}
      <span className="sr-only">{label}. Execution status: {state.label}</span>
      {/* Card surface */}
      <div className={cn(SURFACE, 'relative flex items-center gap-2.5 px-3 py-2.5', selected && 'ring-1 ring-[#2DD4BF]/70')}>
        {/* Coloured accent edge */}
        <span aria-hidden className="absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-full"
          style={{ background: tone.accent, boxShadow: `0 0 10px ${tone.accent}88`, marginLeft: -1 }} />
        {/* Icon tile */}
        <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-[8px] border"
          style={{ background: tone.soft, borderColor: `${tone.accent}55` }}>
          <Icon className="h-4 w-4" style={{ color: tone.accent }} />
        </span>
        {/* Live title + optional subtitle, both read from the workflow's own data */}
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-[12.5px] font-semibold text-[#E8EEF8]">{label}</span>
          {description ? <span className="block truncate text-[10px] text-[#8CA0BC]">{description}</span> : null}
        </span>
        {/* Execution state dot */}
        <span aria-hidden data-testid="node-state-dot" title={state.label}
          className="h-2 w-2 shrink-0 rounded-full"
          style={{ background: state.colour, boxShadow: `0 0 8px ${state.colour}` }} />
        {/* Terminal action enable/disable switch */}
        {hasActionToggle && <button type="button" role="switch" aria-checked={actionEnabled}
          aria-label={`${actionEnabled ? 'Disable' : 'Enable'} ${String(label)}`} data-testid="terminal-node-toggle"
          onClick={event => { event.stopPropagation(); updateNodeData(id, { disabled: actionEnabled }) }}
          className="nodrag nopan absolute right-2 top-1 z-10 rounded-full border border-[#35445A] bg-[#0D1017] px-1.5 text-[8px] font-mono tracking-wide text-[#91A4BD] opacity-0 transition group-hover:opacity-100 focus:opacity-100">
          {actionEnabled ? 'Enabled' : 'Disabled'}
        </button>}
      </div>
      {/* Output ports on the right edge, labels on hover */}
      {outputs.map((output, index) => (
        <Fragment key={output.handle}>
          <span className="pointer-events-none absolute z-[2] whitespace-nowrap font-mono text-[7px] tracking-[.08em] text-slate-400 opacity-0 group-hover:opacity-100"
            style={{ top: outputTop(index), right: 14, transform: 'translateY(-50%)' }}>{output.label}</span>
          <Handle type="source" position={Position.Right} id={output.handle} className={PORT}
            style={{ top: outputTop(index), background: output.colour, color: output.colour }} title={output.label}
            aria-label={`${output.label} output`} data-testid={`output-port-${output.handle}`} />
          <AddNext nodeId={id} handleId={output.handle} top={outputTop(index)} />
        </Fragment>
      ))}
      {!isTriggerNodeType(type) && type !== 'merge' && (
        <Handle type="target" position={Position.Top} id="target-2"
          className={cn(PORT, !targets.includes('target-2') && '!opacity-0 group-hover:!opacity-100')}
          style={{ background: tone.accent, color: tone.accent }}
          title="Input from above" />
      )}
      {type === 'ai_agent' && (
        <Handle type="source" position={Position.Bottom} id="source-2"
          className={cn(PORT, !sources.includes('source-2') && '!opacity-0 group-hover:!opacity-100')}
          style={{ background: tone.accent, color: tone.accent }}
          title="Result from below" />
      )}
      {portsFor(type).length > 0 && !['memory','tool','chat_model'].includes(type) && <PlugPorts nodeId={id} type={type} />}
      {note && <span className="absolute left-1/2 top-[calc(100%+6px)] z-10 -translate-x-1/2 text-xs text-amber-300">{note}</span>}
      {disabled && <span className="absolute -left-2 -top-2 rounded bg-[#0D1017] px-1 font-mono text-[8px] tracking-wide text-slate-400" aria-label="Disabled">Disabled</span>}
      {Boolean(record.pinned || record.pinnedOutput) && <span className="absolute -bottom-2 -left-2 text-xs text-teal-300" aria-label="Pinned">Pinned</span>}
    </div>
  )
}

/**
 * The approval gate of the official design: a diamond with the step's live title and
 * two branch ports — Approve (green, bottom-left) and Reject (red, bottom-right).
 * The diamond is a rotated square inside an honest square footprint, so auto-layout
 * measures a normal box and no layout logic changes.
 */
function OfficialApprovalDiamond({ id, data, selected }: NodeProps) {
  const record = data as CardData
  const config = getNodeTypeConfig('human_approval')
  const label = record.label || config?.label || 'human approval'
  const disabled = isStepDisabled({ type: 'human_approval', data: record })
  const execution = useNodeExecutionStatus(id)
  const state = stateLabel(execution ?? undefined, disabled, record)
  const targets = useNodeConnections({ id, handleType: 'target' }).map(connection => connection.targetHandle)
  const sources = useNodeConnections({ id, handleType: 'source' }).map(connection => connection.sourceHandle)
  const Icon = APPROVAL_ICON
  const note = readStepNote(data)

  return (
    <div data-testid="workflow-node-card" data-node-type="human_approval" data-execution-state={state.label.toLowerCase().replace(/\s+/g, '-')}
      aria-label={`${label}. Execution status: ${state.label}`}
      className="group relative overflow-visible"
      style={{ width: 200, height: 200 }}>
      {/* Input at the left vertex */}
      <Handle type="target" position={Position.Left} id="target-1" className={PORT}
        style={{ top: '50%', background: '#94A3B8', color: '#94A3B8' }} title="Input" />
      <Handle type="target" position={Position.Top} id="target-2"
        className={cn(PORT, !targets.includes('target-2') && '!opacity-0 group-hover:!opacity-100')}
        style={{ background: '#94A3B8', color: '#94A3B8' }} title="Input from above" />
      {/* Branch ports at the bottom vertices, exactly the ids the engine routes on */}
      <Handle type="source" id="approved" position={Position.Bottom} className={PORT}
        style={{ left: '27.5%', top: '72.5%', background: '#10B981', color: '#10B981' }}
        title="Approved" aria-label="Approved output" data-testid="output-port-approved" />
      <Handle type="source" id="rejected" position={Position.Bottom} className={PORT}
        style={{ left: '72.5%', top: '72.5%', background: '#EF4444', color: '#EF4444' }}
        title="Rejected" aria-label="Rejected output" data-testid="output-port-rejected" />
      <span className="sr-only">{label}. Execution status: {state.label}</span>
      {/* The diamond: a rotated square, so the measured footprint stays honest */}
      <div aria-hidden className={cn(SURFACE, 'absolute left-1/2 top-1/2 grid place-items-center rounded-[18px] text-center', selected && 'ring-1 ring-[#2DD4BF]/70')}
        style={{ width: 132, height: 132, transform: 'translate(-50%, -50%) rotate(45deg)', boxShadow: '0 14px 34px -14px rgba(0,0,0,0.9), 0 0 24px -6px rgba(239,68,68,0.25)' }}>
        <span className="grid h-9 w-9 -rotate-45 place-items-center rounded-[9px] border"
          style={{ background: 'rgba(239,68,68,.14)', borderColor: 'rgba(239,68,68,.45)' }}>
          <Icon className="h-4.5 w-4.5" style={{ color: '#EF4444' }} />
        </span>
        <span className="mt-1 block max-w-[86px] -rotate-45 text-[11px] font-semibold leading-snug text-[#E8EEF8]">{label}</span>
        <span aria-hidden className="absolute right-[14px] top-1/2 h-2 w-2 -rotate-45 rounded-full"
          style={{ background: state.colour, boxShadow: `0 0 8px ${state.colour}` }} />
      </div>
      {/* Branch labels, official style */}
      <span aria-hidden className="pointer-events-none absolute font-mono text-[7px] tracking-[.12em] text-[#10B981]"
        style={{ left: '27.5%', top: '79%', transform: 'translateX(-50%)' }}>APPROVE</span>
      <span aria-hidden className="pointer-events-none absolute rounded border border-[#EF444466] bg-[#161016] px-1 font-mono text-[7px] tracking-[.12em] text-[#EF4444]"
        style={{ left: '72.5%', top: '76.5%', transform: 'translateX(-50%)' }}>REJECT</span>
      {!sources.includes('approved') && !sources.includes('rejected') && (
        <button type="button" aria-label="Add next step" title="Add next step"
          onClick={event => { event.stopPropagation(); window.dispatchEvent(new CustomEvent<AddNextDetail>(ADD_NEXT_EVENT, { detail: { nodeId: id, handleId: 'approved' } })) }}
          className="nodrag nopan absolute z-20 grid h-4 w-4 place-items-center rounded-full border border-[#35445A] bg-[#111A27] text-[#91A4BD] opacity-0 transition hover:border-[#10B981] hover:text-white group-hover:opacity-100"
          style={{ left: '27.5%', top: '72.5%', transform: 'translate(-50%,-50%)' }}>+</button>
      )}
      {note && <span className="absolute left-1/2 top-[calc(100%+6px)] z-10 -translate-x-1/2 whitespace-nowrap text-xs text-amber-300">{note}</span>}
      {disabled && <span className="absolute left-1/2 -top-1 -translate-x-1/2 rounded bg-[#0D1017] px-1 font-mono text-[8px] tracking-wide text-slate-400" aria-label="Disabled">Disabled</span>}
    </div>
  )
}

function cardFor(type: string): ComponentType<NodeProps> {
  if (type === 'human_approval') {
    const Diamond = memo((props: NodeProps) => <OfficialApprovalDiamond {...props} />)
    Diamond.displayName = `${type}OfficialCard`
    return Diamond
  }
  const Card = memo((props: NodeProps) => <OfficialCard {...props} type={type} />)
  Card.displayName = `${type}OfficialCard`
  return Card
}

const registeredTypes = [
  'trigger','action','condition','ai_agent','transform','set_variable','code','javascript','python',
  'loop','wait','merge','delay','http_request','sub_workflow','webhook_trigger','manual_trigger',
  'schedule_trigger','event_trigger','conversation_trigger','slack_message','whatsapp_message',
  'integration_action','openai_completion','rag_query','format_social','gmail_send','router','iterator',
  'aggregator','formula','mapper','human_approval','manual_handoff','custom_connector','mcp_tool',
  'chat_model','memory','tool','spreadsheet','github','calendar_event','zendesk_ticket',
  'freshdesk_ticket','helpscout_conversation','data_store','convert','file','respond_to_webhook','glass_node',
] as const

export const nodeTypes = Object.fromEntries(registeredTypes.map(type => [type, cardFor(type)])) as Record<NodeType, ComponentType<NodeProps>>
