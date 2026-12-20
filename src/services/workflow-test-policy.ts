import { classifyNodeSideEffect } from '@/services/workflow-side-effects'

const OPAQUE_TYPES = new Set(['sub_workflow', 'mcp_tool', 'custom_connector', 'custom_connector_action'])
export const MCP_NEVER_TESTED_TYPES: ReadonlySet<string> = new Set(['python'])
export const MCP_NEVER_TESTED_WHY = 'It runs Python on the server, and Python tests are not allowed through an assistant connection. A person can test it in LaylaFlow.'
export const MCP_NO_OUTBOUND_WHY = 'It sends a request to an address typed into the step, and a test run could carry organization data (variables, earlier results) to that address. A person can test it in LaylaFlow.'

export function neverTestedReason(node: { type?: unknown; data?: Record<string, unknown> }): string | null {
  const type = String(node.type ?? '')
  if (MCP_NEVER_TESTED_TYPES.has(type)) return MCP_NEVER_TESTED_WHY
  if (type === 'http_request') return MCP_NO_OUTBOUND_WHY
  if (type === 'file' && node.data?.operation === 'download') return MCP_NO_OUTBOUND_WHY
  return null
}

export interface TestableNode { id: string; type: string; data?: Record<string, unknown> }

/** Shared guard for REST and assistant workflow test runs. */
export function stepsBlockingTestRun(nodes: TestableNode[]): Array<{ nodeId: string; type: string; why: string }> {
  const blockers: Array<{ nodeId: string; type: string; why: string }> = []
  for (const node of nodes) {
    const never = neverTestedReason(node)
    if (never) { blockers.push({ nodeId: node.id, type: node.type, why: never }); continue }
    if (OPAQUE_TYPES.has(node.type)) { blockers.push({ nodeId: node.id, type: node.type, why: 'It can call another workflow or service, so a test run cannot promise it changes nothing.' }); continue }
    const effect = classifyNodeSideEffect({ type: node.type, data: node.data ?? {} } as Parameters<typeof classifyNodeSideEffect>[0])
    if (effect.effect === 'external_write') blockers.push({ nodeId: node.id, type: node.type, why: effect.summary || 'It writes to another app.' })
  }
  return blockers
}
