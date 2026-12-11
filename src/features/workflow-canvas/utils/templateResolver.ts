import type { WorkflowExecutionContext } from '../types/datastore'
import { resolveWorkflowTemplates } from '@/services/workflow-template'

/**
 * Keep Canvas previews and node configuration interpolation on the exact same
 * parser and path-safety rules as the server execution engine.
 *
 * Secret values are intentionally not template-resolvable; credentials remain
 * in the server-side credential vault.
 */
export function resolveExpression(
  input: string,
  context: WorkflowExecutionContext,
): unknown {
  return resolveWorkflowTemplates(input, context as unknown as Record<string, unknown>)
}

export function resolveConfigObject(
  config: Record<string, unknown>,
  context: WorkflowExecutionContext,
): Record<string, unknown> {
  return resolveWorkflowTemplates(
    config,
    context as unknown as Record<string, unknown>,
  )
}
