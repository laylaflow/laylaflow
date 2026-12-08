export interface PriorNodeExecution {
  node_type?: unknown
  status?: unknown
  input?: unknown
  error?: unknown
}

const SAFE_COMPLETED_NODE_TYPES = new Set([
  'manual_trigger', 'webhook_trigger', 'respond_to_webhook', 'convert', 'file', 'set_variable', 'formula', 'condition',
  'filter', 'delay', 'merge', 'split', 'loop', 'wait', 'transform', 'trigger',
])

export function isSafeNodeToReplay(node: PriorNodeExecution): boolean {
  const nodeType = String(node.node_type || '')
  const input = node.input && typeof node.input === 'object' && !Array.isArray(node.input)
    ? node.input as Record<string, unknown>
    : {}
  if (nodeType === 'http_request') {
    return ['GET', 'HEAD', 'OPTIONS'].includes(String(input.method || input.httpMethod || 'GET').toUpperCase())
  }
  if (nodeType === 'zendesk_ticket' || nodeType === 'freshdesk_ticket') {
    return String(input.operation || 'read_ticket') === 'read_ticket'
  }
  if (nodeType === 'helpscout_conversation') {
    return String(input.operation || 'read_conversation') === 'read_conversation'
  }
  if (nodeType === 'github') {
    return String(input.operation || 'read_pr_files') === 'read_pr_files'
  }
  if (nodeType === 'spreadsheet') {
    return String(input.operation || 'read_rows') === 'read_rows'
  }
  return SAFE_COMPLETED_NODE_TYPES.has(nodeType)
}

/**
 * Retry starts the workflow from its beginning, not from a checkpoint. Only
 * completed nodes proven not to have performed external actions may be replayed.
 * Ambiguous timeout/transport failures on a node that is not proven pure or
 * read-only are blocked too: the provider may have committed before the
 * response was lost, even though the node never reached status=success.
 */
export function findUnsafeWorkflowRetryNode(nodes: PriorNodeExecution[]): PriorNodeExecution | undefined {
  return nodes.find(node => {
    const error = node.error && typeof node.error === 'object' ? node.error as Record<string, unknown> : {}
    if (node.status === 'success' || node.status === 'completed') return !isSafeNodeToReplay(node)

    if (
      error.code === 'EXECUTION_OUTCOME_UNKNOWN'
      || error.code === 'PROVIDER_OUTCOME_UNKNOWN'
      || error.code === 'WORKER_CRASH_DURING_NODE'
      || error.outcome === 'unknown'
    ) return true

    // The executor can time out or lose its transport after an external write
    // was accepted. Such a node is not a successful checkpoint, but replaying
    // the entire workflow would still repeat its potentially committed effect.
    if (error.code === 'TIMEOUT' || error.code === 'EXECUTION_ERROR') {
      return !isSafeNodeToReplay(node)
    }
    return false
  })
}
