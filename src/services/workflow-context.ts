/**
 * Merge a node's public output into workflow context without allowing user
 * data to overwrite engine-owned routing metadata or the original trigger.
 */
export function mergeWorkflowNodeOutput(
  context: Record<string, unknown>,
  nodeId: string,
  output: Record<string, unknown>,
): Record<string, unknown> {
  const publicOutput = Object.fromEntries(Object.entries(output).filter(([key]) => key !== 'triggerData' && key !== 'vars' && key !== 'system' && !key.startsWith('__laylaflow_')))
  // `vars` holds the organization variables; a step's output can never replace them.
  const merged = { ...context, [nodeId]: output, ...publicOutput }
  for (const [key, value] of Object.entries(context)) {
    if (key === 'triggerData' || key === 'vars' || key === 'system' || key.startsWith('__laylaflow_')) merged[key] = value
  }
  return merged
}
