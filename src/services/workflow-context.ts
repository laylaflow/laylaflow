/**
 * Merge a node's public output into workflow context without allowing user
 * data to overwrite engine-owned routing metadata or the original trigger.
 */
export function mergeWorkflowNodeOutput(
  context: Record<string, unknown>,
  nodeId: string,
  output: Record<string, unknown>,
): Record<string, unknown> {
  const protectedKeys = new Set(['triggerData', ...Object.keys(context).filter(key => key.startsWith('__flowpilot_'))])
  const publicOutput = Object.fromEntries(Object.entries(output).filter(([key]) => !protectedKeys.has(key)))
  return { ...context, [nodeId]: output, ...publicOutput }
}
