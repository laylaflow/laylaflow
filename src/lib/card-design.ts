/**
 * The canvas card design in one place: card sizes (used by the cards and by the auto-layout, so tidy spacing
 * matches what is drawn), the colour family of each kind of step and the status a step shows at rest.
 */
import { isTriggerNodeType } from './canvas-graph'

/** Width of a step card, shared by rendering and auto-layout. */
export const STEP_CARD_WIDTH = 260
/** Height of the compact reference card's horizontal header. */
export const STEP_CARD_MIN_HEIGHT = 72
/** Extra height of an AI Agent card for its Add Tool bar. */
export const ADD_TOOL_BAR = 34
/** Vertical room each output port needs on the right edge when a step has several. */
export const OUTPUT_PORT_PITCH = 20
/** The reference card renders settings in the existing inspector, not inside the card. */
export const SETTING_BOX = 0
/** Inline approve/reject controls remain below human-approval cards. */
export const APPROVAL_CARD_SIZE = { width: 190, height: 190 } as const
/** A plug-in card (Chat Model, Memory, Tool) that hangs under an AI Agent. */
export const SUB_CARD_SIZE = { width: 168, height: 52 } as const
/** Room under an AI Agent for its plug-in ports. */
export const PLUG_PORT_STRIP = 24

/** Height of the header part of a card (icon, name, status, summary), where the input and output ports sit. */
export function stepHeaderHeight(outputCount: number): number {
  // Up to three outputs share the standard header, so a three-way split lines up with the steps around it.
  return Math.max(STEP_CARD_MIN_HEIGHT, outputCount * OUTPUT_PORT_PITCH + 16)
}

export function stepCardHeight(outputCount: number, withAddTool = false, withSetting = true, withApprovalActions = false): number {
  if (withApprovalActions) return APPROVAL_CARD_SIZE.height
  return stepHeaderHeight(outputCount) + (withSetting ? SETTING_BOX : 0) + (withAddTool ? ADD_TOOL_BAR : 0)
}

/** Steps that finish a workflow: drawn as the End card, with no output and no setting box. */
export function isEndStep(type: string): boolean {
  return END_TYPES.has(type)
}

/** How many outputs a step shows on its right edge (the plain single output counts as one). */
export function outputCountFor(type: string, data: Record<string, unknown> | undefined, withErrorPort: boolean): number {
  const base = type === 'condition' || type === 'human_approval' ? 2
    : type === 'router' ? routerRoutes(data).length
      : 1
  return base + (withErrorPort ? 1 : 0)
}

export function routerRoutes(data: Record<string, unknown> | undefined): string[] {
  return String(data?.routes || 'primary,secondary').split(',').map(route => route.trim()).filter(Boolean).slice(0, 8)
}

export type CardTone = 'trigger' | 'ai' | 'logic' | 'flow' | 'email' | 'chat' | 'app' | 'data' | 'end'

export interface ToneColours {
  /** Card border, ports and the line leaving the card. */
  border: string
  /** Icon tile fill (the icon on it is white). */
  solid: string
  /** Status pill fill. */
  tint: string
  /** Status pill text and dot. */
  ink: string
}

export const TONES: Record<CardTone, ToneColours> = {
  trigger: { border: '#34d399', solid: '#22c55e', tint: '#dcfce7', ink: '#15803d' },
  ai: { border: '#a78bfa', solid: '#7c3aed', tint: '#ede9fe', ink: '#6d28d9' },
  logic: { border: '#c4b5fd', solid: '#6d28d9', tint: '#dcfce7', ink: '#15803d' },
  flow: { border: '#60a5fa', solid: '#3b82f6', tint: '#dbeafe', ink: '#1d4ed8' },
  email: { border: '#f87171', solid: '#ef4444', tint: '#fee2e2', ink: '#be123c' },
  chat: { border: '#5eead4', solid: '#14b8a6', tint: '#dcfce7', ink: '#15803d' },
  app: { border: '#6ee7b7', solid: '#10b981', tint: '#dcfce7', ink: '#15803d' },
  data: { border: '#fbbf24', solid: '#f59e0b', tint: '#fef3c7', ink: '#b45309' },
  end: { border: '#334155', solid: '#1e293b', tint: '#e2e8f0', ink: '#1e293b' },
}

const AI_TYPES = new Set(['ai_agent', 'openai_completion', 'rag_query', 'format_social', 'chat_model'])
const LOGIC_TYPES = new Set(['router', 'condition'])
const END_TYPES = new Set(['end', 'end_node', 'respond_to_webhook'])
const FLOW_TYPES = new Set(['human_approval', 'manual_handoff', 'delay', 'wait', 'merge', 'loop', 'iterator', 'aggregator', 'sub_workflow'])
const EMAIL_TYPES = new Set(['gmail_send'])
const CHAT_TYPES = new Set(['slack_message', 'whatsapp_message'])
const DATA_TYPES = new Set(['transform', 'set_variable', 'code', 'javascript', 'python', 'formula', 'mapper', 'convert', 'file', 'data_store', 'memory', 'tool'])
const EMAIL_APPS = new Set(['gmail', 'outlook', 'microsoft_outlook', 'sendgrid', 'mailchimp', 'smtp', 'resend', 'postmark', 'mailgun', 'email', 'brevo'])
const CHAT_APPS = new Set(['slack', 'whatsapp', 'telegram', 'discord', 'microsoft_teams', 'teams', 'twilio', 'intercom', 'messenger'])

export function cardToneFor(type: string, data?: Record<string, unknown>): CardTone {
  if (isTriggerNodeType(type)) return 'trigger'
  if (AI_TYPES.has(type)) return 'ai'
  if (LOGIC_TYPES.has(type)) return 'logic'
  if (END_TYPES.has(type)) return 'end'
  if (FLOW_TYPES.has(type)) return 'flow'
  if (EMAIL_TYPES.has(type)) return 'email'
  if (CHAT_TYPES.has(type)) return 'chat'
  if (DATA_TYPES.has(type)) return 'data'
  const app = String(data?.integration ?? '').toLowerCase()
  if (EMAIL_APPS.has(app)) return 'email'
  if (CHAT_APPS.has(app)) return 'chat'
  return 'app'
}

export interface Pill { label: string; ink: string; fill: string; pulse?: boolean }

const WAITING: Pill = { label: 'Waiting', ink: '#ea580c', fill: '#ffedd5' }

/** The status pill a step shows when no run is selected. */
export function restingStatus(type: string, data?: Record<string, unknown>): Pill {
  const tone = TONES[cardToneFor(type, data)]
  if (type === 'ai_agent' || type === 'openai_completion' || type === 'rag_query' || type === 'format_social') return { label: 'Active', ink: tone.ink, fill: tone.tint }
  if (type === 'human_approval' || type === 'manual_handoff') return WAITING
  if (LOGIC_TYPES.has(type)) return { label: 'Smart', ink: tone.ink, fill: tone.tint }
  if (END_TYPES.has(type)) return { label: 'Complete', ink: tone.ink, fill: tone.tint }
  return { label: 'Ready', ink: tone.ink, fill: tone.tint }
}

/** Size a card will be drawn at, for laying a workflow out before the canvas has measured it. */
/** How far below a card's top its input and output ports sit: the middle of its header. */
export function stepAnchor(type: string, data: Record<string, unknown> | undefined, withErrorPort = false): number {
  if (type === 'chat_model' || type === 'memory' || type === 'tool') return SUB_CARD_SIZE.height / 2
  return type === 'human_approval' ? APPROVAL_CARD_SIZE.height / 2 : stepHeaderHeight(isEndStep(type) ? 1 : outputCountFor(type, data, withErrorPort)) / 2
}

export function estimatedCardSize(node: { type: string; data?: Record<string, unknown> }, withErrorPort = false): { width: number; height: number } {
  if (node.type === 'chat_model' || node.type === 'memory' || node.type === 'tool') return { width: SUB_CARD_SIZE.width, height: SUB_CARD_SIZE.height }
  return { width: node.type === 'human_approval' ? APPROVAL_CARD_SIZE.width : STEP_CARD_WIDTH, height: stepCardHeight(isEndStep(node.type) ? 1 : outputCountFor(node.type, node.data, withErrorPort), node.type === 'ai_agent', !isEndStep(node.type), node.type === 'human_approval') }
}
