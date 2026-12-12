/** LaylaFlow canvas connector identity — light production mode. */

// Category accent colors (left vertical stripe on each card)
export const ACCENT_TRIGGER = '#8B5CF6'    // Violet — Triggers
export const ACCENT_AI = '#D97706'         // Amber — AI Agents
export const ACCENT_ACTION = '#3B82F6'     // Blue — Actions
export const ACCENT_LOGIC = '#0EA5E9'      // Sky — Logic / Conditions
export const ACCENT_APPROVAL = '#F97316'  // Orange — Approvals
export const ACCENT_AI_GRADIENT_FROM = '#00D4AA'
export const ACCENT_AI_GRADIENT_TO = '#7C5CFF'

// Edge colors
export const CONNECTOR_FROM = '#8B5CF6'
export const CONNECTOR_TO = '#3B82F6'
export const CONNECTOR_FAILED = '#DC2626'
export const CONNECTOR_TRUE = '#16A34A'
export const CONNECTOR_FALSE = '#DC2626'
export const CONNECTOR_APPROVED = '#16A34A'
export const CONNECTOR_REJECTED = '#DC2626'
export const CONNECTOR_ERROR = '#D97706'
export const CONNECTOR_REVIEW = '#F59E0B'
export const CONNECTOR_CORNER_RADIUS = 14
export const PLANE_PATH = 'M7 0 L-6 -5.5 L-3 0 L-6 5.5 Z'
export const CONNECTOR_ATTACHMENT = '#8b5cf6'

/** Map a node type to its category accent color for the left stripe. */
export function nodeAccentColor(type: string): string {
  if (type === 'webhook_trigger' || type === 'manual_trigger' || type === 'schedule_trigger' || type === 'event_trigger' || type === 'conversation_trigger' || type === 'jarvis_trigger' || type === 'trigger') return ACCENT_TRIGGER
  if (type === 'ai_agent' || type === 'openai_completion' || type === 'rag_query' || type === 'format_social' || type === 'chat_model' || type === 'memory') return ACCENT_AI
  if (type === 'human_approval' || type === 'manual_handoff') return ACCENT_APPROVAL
  if (type === 'condition' || type === 'router' || type === 'code' || type === 'javascript' || type === 'formula' || type === 'mapper' || type === 'loop' || type === 'iterator' || type === 'aggregator' || type === 'merge' || type === 'set_variable' || type === 'delay' || type === 'sub_workflow' || type === 'mcp_tool') return ACCENT_LOGIC
  return ACCENT_ACTION
}
