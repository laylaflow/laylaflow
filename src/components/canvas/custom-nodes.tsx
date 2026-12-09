'use client'

/**
 * LaylaFlow Circuit-Card node system.
 * Keeps the React Flow node contract and existing canvas events while replacing
 * the former light cards with the dark tactile telemetry cards from the approved reference.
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
import {
  Zap, Webhook, Brain, GitBranch, Database, Globe, Mail, MessageSquare,
  Clock3, Code2, Braces, Repeat2, Merge, Timer, ShieldCheck, Plug,
  Sparkles, Bot, Terminal, FileText, CalendarDays, Github, Table2,
  Workflow, WandSparkles, Search, Send, UserRoundCheck, Puzzle, Flag,
  ChevronDown, Wrench, Ban, Pin, Plus,
} from 'lucide-react'

type CardData = { label?: string; description?: string; [key: string]: unknown }
type Output = { handle: string; label: string; colour: string }

export const ADD_NEXT_EVENT = 'laylaflow:add-next'
export interface AddNextDetail { nodeId: string; handleId: string; at?: { x: number; y: number } }
export const ADD_SUBNODE_EVENT = 'laylaflow:add-subnode'
export interface AddSubNodeDetail { nodeId: string; handle: string }
export const OPEN_NODE_PROPERTIES_EVENT = 'laylaflow:open-node-properties'

const COLOURS = {
  amber: { accent: '#F59E0B', soft: 'rgba(245,158,11,.12)', label: 'TRIGGER' },
  violet: { accent: '#8B5CF6', soft: 'rgba(139,92,246,.13)', label: 'AI AGENT' },
  cyan: { accent: '#06B6D4', soft: 'rgba(6,182,212,.12)', label: 'LOGIC' },
  emerald: { accent: '#10B981', soft: 'rgba(16,185,129,.12)', label: 'ACTION' },
  red: { accent: '#EF4444', soft: 'rgba(239,68,68,.12)', label: 'FALLBACK' },
} as const

function category(type: string, data: Record<string, unknown>) {
  if (type === 'human_approval' || isTriggerNodeType(type)) return COLOURS.amber
  if (['ai_agent','openai_completion','rag_query','chat_model','memory','tool','format_social'].includes(type)) return COLOURS.violet
  if (['condition','router','merge','iterator','aggregator','formula','mapper','set_variable','transform'].includes(type)) return COLOURS.cyan
  if (type === 'slack_message' && String(data.route ?? '').toLowerCase().includes('reject')) return COLOURS.red
  if (['action','http_request','gmail_send','integration_action','webhook_trigger','respond_to_webhook','data_store','spreadsheet','github','calendar_event','zendesk_ticket','freshdesk_ticket','helpscout_conversation'].includes(type)) return COLOURS.emerald
  return COLOURS.cyan
}

const ICONS: Record<string, ComponentType<{ className?: string; style?: CSSProperties }>> = {
  Zap, Webhook, Brain, GitBranch, Database, Globe, Mail, MessageSquare,
  Clock3, Code2, Braces, Repeat2, Merge, Timer, ShieldCheck, Plug,
  Sparkles, Bot, Terminal, FileText, CalendarDays, Github, Table2,
  Workflow, WandSparkles, Search, Send, UserRoundCheck, Puzzle, Flag,
}

function iconFor(type: string, hint?: string) {
  const byType: Record<string, ComponentType<{ className?: string; style?: CSSProperties }>> = {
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
  return byType[type] || ICONS[hint || ''] || Puzzle
}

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

function Preview({ type, data }: { type: string; data: Record<string, unknown> }) {
  const fields = ['model','app','operation','method','url','channel','table','schedule','event','condition','score','evaluationCriteria','approvalCriteria','message','prompt','status']
  const key = fields.find(field => typeof data[field] === 'string' && String(data[field]).trim())
  const value = key ? String(data[key]) : (getNodeTypeConfig(type)?.description || type.replace(/_/g, ' '))
  return (
    <div className="mt-3 flex min-h-8 items-center gap-2 rounded-md border border-[#202A39] bg-[#090D14] px-2.5 py-1.5">
      <span className="shrink-0 font-mono text-[9px] uppercase tracking-[.13em] text-[#64748B]">{key || 'DETAIL'}</span>
      <span className="min-w-0 truncate text-[10px] text-[#A9B6C9]">{value}</span>
      <ChevronDown className="ml-auto h-3 w-3 shrink-0 text-[#64748B]" />
    </div>
  )
}

function AddNext({ nodeId, handleId, top }: { nodeId: string; handleId: string; top: string }) {
  const connections = useNodeConnections({ id: nodeId, handleType: 'source', handleId })
  if (connections.length > 0) return null
  return <button type="button" aria-label="Add next step" title="Add next step"
    onClick={event => {
      event.stopPropagation()
      window.dispatchEvent(new CustomEvent<AddNextDetail>(ADD_NEXT_EVENT, { detail: { nodeId, handleId } }))
    }}
    className="nodrag nopan absolute right-[-13px] z-20 grid h-4 w-4 place-items-center rounded-full border border-[#35445A] bg-[#111A27] text-[#91A4BD] opacity-0 transition hover:border-[#06B6D4] hover:text-white group-hover:opacity-100"
    style={{ top, transform: 'translate(50%,-50%)' }}>+</button>
}

const PORT = 'laylaflow-port !h-[10px] !w-[10px] !rounded-full !border-2 !border-[#07090D] !cursor-crosshair !shadow-[0_0_9px_currentColor] transition-transform hover:!scale-150'


const PLUG_COLOUR: Record<AttachmentPort['accepts'], string> = { chat_model: '#8B5CF6', memory: '#06B6D4', tool: '#F59E0B' }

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

function CircuitCard({ id, data, selected, type }: NodeProps & { type: string }) {
  const record = data as CardData
  const updateNodeData = useAppStore(state => state.updateNodeData)
  const terminalActionLabels = new Set(['HUBSPOT_CRM_UPSERT', 'OUTREACH_SEQUENCE', 'EXECUTE_OUTREACH_SEND', 'LOG_REJECTION_SLACK', 'SLACK_SALES_ALERT', 'CALENDLY_ROUTER', 'NURTURE_CAMPAIGN'])
  const hasActionToggle = terminalActionLabels.has(String(record.label ?? id))
  const actionEnabled = record.disabled !== true
  const config = getNodeTypeConfig(type)
  const tone = category(type, record)
  const Icon = iconFor(type, config?.icon)
  const label = record.label || config?.label || type.replace(/_/g, ' ')
  const description = record.description || config?.description || 'Workflow operation'
  const disabled = isStepDisabled({ type, data: record })
  const execution = useNodeExecutionStatus(id)
  const state = stateLabel(execution ?? undefined, disabled, record)
  const outputs = outputPorts(type, record, tone.accent)
  if (exposesErrorPort(type, record) && !outputs.some(output => output.handle === 'error')) outputs.push({ handle: 'error', label: 'ERROR', colour: '#EF4444' })
  const hasInput = !isTriggerNodeType(type)
  const targets = useNodeConnections({ id, handleType: 'target' }).map(connection => connection.targetHandle)
  const sources = useNodeConnections({ id, handleType: 'source' }).map(connection => connection.sourceHandle)
  const note = readStepNote(data)
  const isApproval = type === 'human_approval'
  const titleId = `node-title-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`
  const outputTop = (index: number) => `${((index + 1) / (outputs.length + 1)) * 100}%`

  return (
    <article data-testid="workflow-node-card" data-node-type={type} aria-labelledby={titleId}
      className={cn('lf-circuit-card group relative overflow-visible', selected && 'is-selected', disabled && 'opacity-55')}
      style={{ '--node-accent': tone.accent, '--node-accent-soft': tone.soft, width: 190 } as CSSProperties}>
      <span className="lf-card-spine" aria-hidden="true" />
      {hasInput && <Handle type="target" position={Position.Left} id="target-1" className={PORT}
        style={{ top: type === 'merge' ? '34%' : '50%', background: tone.accent, color: tone.accent }} title="Input" />}
      {type === 'merge' && <Handle type="target" position={Position.Left} id="target-2" className={PORT}
        style={{ top: '68%', background: tone.accent, color: tone.accent }} title="Second input" />}

      <div className="px-3 pt-3 pb-2">
        <div className="flex items-start gap-2.5">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md border"
            style={{ color: tone.accent, background: tone.soft, borderColor: `${tone.accent}44` }}>
            <Icon className="h-[17px] w-[17px]" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <h3 id={titleId} title={label} className="min-w-0 flex-1 truncate font-sans text-[11px] font-semibold tracking-[.015em] text-[#E5ECF5]">{label}</h3>
              <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: state.colour, boxShadow: `0 0 8px ${state.colour}` }} />
            </div>
            <div className="mt-1 truncate font-mono text-[8px] tracking-[.08em] text-[#627188]">// {id.slice(0, 18).toUpperCase()}</div>
          </div>
        </div>
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="font-mono text-[8px] uppercase tracking-[.14em]" style={{ color: tone.accent }}>{tone.label}</span>
          <div className="flex items-center gap-2">
            <span className="rounded-sm border px-1.5 py-[2px] font-mono text-[8px] font-semibold tracking-[.08em]"
              style={{ color: state.colour, borderColor: `${state.colour}55`, background: `${state.colour}12` }}>{state.label}</span>
            {hasActionToggle && <button type="button" role="switch" aria-checked={actionEnabled}
              aria-label={`${actionEnabled ? 'Disable' : 'Enable'} ${String(label)}`} data-testid="terminal-node-toggle"
              onClick={event => { event.stopPropagation(); updateNodeData(id, { disabled: actionEnabled }) }}
              className={cn('nodrag nopan relative h-[13px] w-[25px] rounded-full border transition-colors', actionEnabled ? 'border-[#10B981] bg-[#10B981]' : 'border-[#475569] bg-[#263144]')}>
              <span className={cn('absolute top-[1px] h-[9px] w-[9px] rounded-full bg-white transition-transform', actionEnabled ? 'translate-x-[12px]' : 'translate-x-[1px]')} />
            </button>}
          </div>
        </div>
        <p className="mt-2 line-clamp-2 min-h-[26px] text-[10px] leading-[13px] text-[#91A0B5]">{description}</p>
        <Preview type={type} data={record} />
        {isApproval && (
          <div className="mt-3 grid grid-cols-2 gap-1.5">
            <button type="button" className="nodrag nopan rounded border border-[#10B981]/50 bg-[#10B981]/10 px-2 py-1.5 font-mono text-[8px] font-bold tracking-[.12em] text-[#34D399] hover:bg-[#10B981]/20"
              onClick={event => { event.stopPropagation(); window.dispatchEvent(new CustomEvent('laylaflow:approval-decision', { detail: { nodeId: id, decision: 'approved' } })) }}>APPROVE</button>
            <button type="button" className="nodrag nopan rounded border border-[#EF4444]/50 bg-[#EF4444]/10 px-2 py-1.5 font-mono text-[8px] font-bold tracking-[.12em] text-[#F87171] hover:bg-[#EF4444]/20"
              onClick={event => { event.stopPropagation(); window.dispatchEvent(new CustomEvent('laylaflow:approval-decision', { detail: { nodeId: id, decision: 'rejected' } })) }}>REJECT</button>
          </div>
        )}
      </div>

      {outputs.map((output, index) => (
        <Fragment key={output.handle}>
          <span className="pointer-events-none absolute right-3 z-[2] -translate-y-1/2 font-mono text-[7px] font-semibold tracking-[.1em]"
            style={{ top: outputTop(index), color: output.colour }}>{output.label}</span>
          <Handle type="source" position={Position.Right} id={output.handle} className={PORT}
            style={{ top: outputTop(index), background: output.colour, color: output.colour }}
            title={output.label} aria-label={`${output.label} output`} data-testid={`output-port-${output.handle}`} />
          <AddNext nodeId={id} handleId={output.handle} top={outputTop(index)} />
        </Fragment>
      ))}
      {!isTriggerNodeType(type) && type !== 'merge' && (
        <Handle type="target" position={Position.Top} id="target-2"
          className={cn(PORT, !targets.includes('target-2') && '!opacity-0 group-hover:!opacity-100')}
          style={{ background: tone.accent, color: tone.accent }} title="Input from above" />
      )}
      {type === 'ai_agent' && (
        <Handle type="source" position={Position.Bottom} id="source-2"
          className={cn(PORT, !sources.includes('source-2') && '!opacity-0 group-hover:!opacity-100')}
          style={{ background: tone.accent, color: tone.accent }} title="Result from below" />
      )}
      {portsFor(type).length > 0 && !['memory','tool','chat_model'].includes(type) && <PlugPorts nodeId={id} type={type} />}
      {note && <div className="absolute left-1/2 top-[calc(100%+6px)] z-10 w-[190px] -translate-x-1/2 rounded border border-amber-500/30 bg-[#17130B] px-2 py-1 font-mono text-[9px] text-amber-200">{note}</div>}
      {disabled && <span className="absolute -left-2 -top-2 rounded-full border border-[#39465A] bg-[#111925] p-1 text-[#94A3B8]"><Ban className="h-3 w-3" /></span>}
      {Boolean(record.pinned || record.pinnedOutput) && <span className="absolute -bottom-2 -left-2 rounded-full border border-cyan-500/40 bg-[#0B2029] p-1 text-cyan-300"><Pin className="h-3 w-3" /></span>}
    </article>
  )
}

function cardFor(type: string): ComponentType<NodeProps> {
  const Card = memo((props: NodeProps) => <CircuitCard {...props} type={type} />)
  Card.displayName = `${type}CircuitCard`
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
