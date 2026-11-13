/**
 * Shared building blocks for the built-in workflow templates: the template
 * type and the helpers that build nodes, edges and expressions. Contains no
 * template data, so it is safe in the browser bundle.
 */

import type { WorkflowDefinition, WorkflowNode, WorkflowEdge } from '@/lib/types'

export interface WorkflowTemplate {
  /** Stable unique id. */
  id: string
  /** Human-readable name shown in the gallery. */
  name: string
  /** One-line description shown under the name. */
  description: string
  /** Category for grouping (e.g. "Sales", "DevOps", "AI"). */
  category: string
  /** The complete workflow definition inserted on click. */
  definition: WorkflowDefinition
  /** Premium templates need a Pro or Enterprise plan, except the few listed in
   *  FREE_PREMIUM_TEMPLATE_IDS (src/lib/template-plans.ts). The gate is enforced
   *  on the server, which only sends the steps after checking the plan. */
  premium?: boolean
  /**
   * Example input the template's references and expressions were written
   * against: the JSON a webhook receives, or the input a manual run is given.
   * Tests run every router and condition against it.
   */
  sampleInput?: Record<string, unknown>
}

/** Helper to build a node with sensible defaults. */
export function n(id: string, type: WorkflowNode['type'], x: number, y: number, data: Record<string, unknown> = {}): WorkflowNode {
  return { id, type, position: { x, y }, data: { label: id, ...data } }
}

/** Helper to build an edge. */
export function e(id: string, source: string, target: string, sourceHandle?: string): WorkflowEdge {
  return { id, source, target, ...(sourceHandle ? { sourceHandle } : {}) }
}

/** A Spreadsheet step that reads rows. The user connects Google Sheets and pastes their sheet link. */
export function sheetRead(id: string, x: number, y: number, label: string, range: string, maxRows = 500): WorkflowNode {
  return n(id, 'spreadsheet', x, y, { label, operation: 'read_rows', credentialId: '', spreadsheet: '', range, headerRow: true, maxRows })
}

/** A Spreadsheet step that adds one row. `values` are the cells, left to right. */
export function sheetAppend(id: string, x: number, y: number, label: string, range: string, values: string[]): WorkflowNode {
  return n(id, 'spreadsheet', x, y, { label, operation: 'append_row', credentialId: '', spreadsheet: '', range, values })
}

/**
 * Expression helpers. Templates must not hardcode a branch, so routers and
 * conditions read what an earlier step produced. Expressions are evaluated by
 * the safe evaluator (no `??`; use `||`).
 */
/** The first label that appears in the value, in the order given, else `fallback`. */
export const labelIn = (expr: string, labels: string[], fallback: string) =>
  `[${labels.map(l => `'${l}'`).join(', ')}].find(l => String(${expr}).toLowerCase().includes(l)) || '${fallback}'`
/** The label an AI step replied with. Tolerates punctuation and extra words. */
export const aiLabel = (id: string, labels: string[], fallback: string) => labelIn(`$["${id}"].response`, labels, fallback)
/** True when the AI step's reply contains the word. */
export const aiSays = (id: string, word: string) => `String($["${id}"].response).toLowerCase().includes('${word}')`
/**
 * The JSON an AI step returned, tolerating a markdown code fence. If the reply
 * is not JSON the step fails the run instead of guessing, which is the safe
 * outcome for risk and money checks.
 */
export const aiJson = (id: string) =>
  `JSON.parse(String($["${id}"].response).replaceAll('\`\`\`json', '').replaceAll('\`\`\`', '').trim())`
