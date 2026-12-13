/**
 * Live preview for expression fields: what a field resolves to, using the
 * latest run's step outputs, the organization's variables and the workflow's
 * variable defaults. Secret values never reach the page, so a secret shows
 * as [Secret].
 *
 * Pure functions. The resolver is the same one the engine uses.
 */

import { resolveWorkflowTemplates } from '@/services/workflow-template'
import type { WorkflowDefinition, WorkflowVariable } from '@/lib/types'
import { upstreamNodeIds } from '@/lib/insert-data'

export const SECRET_PREVIEW = '[Secret]'

const VARIABLE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/

export interface PreviewVariable {
  key: string
  value: string
  hasValue?: boolean
  environment?: string | null
}

export interface PreviewInput {
  definition: WorkflowDefinition
  nodeId: string
  /** Step outputs from the latest successful run, keyed by step id. */
  outputs: Record<string, Record<string, unknown>>
  variables: PreviewVariable[]
}

/** The context the resolver reads: step outputs, vars (organization), workflow (defaults). */
export function buildPreviewContext({ definition, nodeId, outputs, variables }: PreviewInput): Record<string, unknown> {
  const ids = upstreamNodeIds(definition, nodeId).filter(id => outputs[id])
  const context: Record<string, unknown> = { __laylaflow_node_ids: ids }
  for (const id of ids) context[id] = outputs[id]

  const vars: Record<string, string> = {}
  for (const variable of variables) {
    if (!VARIABLE_NAME.test(variable.key)) continue
    if (variable.hasValue === true) {
      vars[variable.key] = SECRET_PREVIEW
      continue
    }
    // Prefer the value for "all" or production; otherwise keep the first one seen.
    const preferred = variable.environment === 'all' || variable.environment === 'production' || !variable.environment
    if (!(variable.key in vars) || preferred) vars[variable.key] = variable.value
  }
  context.vars = vars

  const workflow: Record<string, unknown> = {}
  for (const item of (definition.variables ?? []) as WorkflowVariable[]) {
    if (VARIABLE_NAME.test(item.name)) workflow[item.name] = item.defaultValue
  }
  context.workflow = workflow
  return context
}

/** Resolve one field value against a preview context. Returns null if it cannot be resolved. */
export function previewExpression(value: string, context: Record<string, unknown>): string | null {
  try {
    const resolved = resolveWorkflowTemplates<unknown>(value, context)
    if (resolved === undefined || resolved === null) return ''
    return typeof resolved === 'string' ? resolved : JSON.stringify(resolved)
  } catch {
    return null
  }
}
