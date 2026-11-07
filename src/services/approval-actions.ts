import type { WorkflowDefinition } from '@/lib/types'
import { buildMcpApprovalArguments } from './mcp-server-registry'
import { resolveWorkflowTemplates } from './workflow-template'

type DefinitionNode = WorkflowDefinition['nodes'][number]
type DefinitionEdge = WorkflowDefinition['edges'][number]

export interface ApprovalActionPreview {
  nodeId: string
  type: string
  label: string
  operation?: string
  method?: string
  argumentsSha256?: string | null
  argumentsPreview?: string
  argumentsTruncated?: boolean
}

/**
 * What a Human Approval step tells its reviewer about the nodes that run right after it.
 * Pure, so it can be tested without the engine. MCP Tool nodes also record the hash and a
 * redacted preview of their final arguments (resolved against the current context), which the
 * node later re-checks before it sends anything.
 */
export function buildDownstreamApprovalActions(
  nodes: readonly DefinitionNode[],
  edges: readonly DefinitionEdge[],
  approvalNodeId: string,
  context: Record<string, unknown>,
): ApprovalActionPreview[] {
  return edges
    .filter(edge => edge.source === approvalNodeId)
    .map(edge => nodes.find(candidate => candidate.id === edge.target))
    .filter((candidate): candidate is DefinitionNode => Boolean(candidate))
    .map(candidate => ({
      nodeId: candidate.id,
      type: candidate.type,
      label: String(candidate.data.label || candidate.type).slice(0, 120),
      operation: typeof candidate.data.operation === 'string' ? candidate.data.operation.slice(0, 120) : undefined,
      method: typeof candidate.data.method === 'string' ? candidate.data.method.slice(0, 12) : undefined,
      ...(candidate.type === 'mcp_tool' ? buildMcpApprovalArguments(resolveWorkflowTemplates(candidate.data, context).arguments) : {}),
    }))
}
