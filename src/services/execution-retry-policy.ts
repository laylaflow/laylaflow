type PriorNodeExecution = {
  node_type?: unknown
  status?: unknown
  input?: unknown
  error?: unknown
}

const SAFE_COMPLETED_NODE_TYPES = new Set([
  'manual_trigger', 'webhook_trigger', 'set_variable', 'formula', 'condition',
  'filter', 'delay', 'merge', 'split', 'loop', 'wait', 'transform', 'trigger',
])

/**
 * Retry starts the workflow from its beginning, not from a checkpoint. Only
 * completed nodes proven not to have performed external actions may be replayed.
 */
export function findUnsafeWorkflowRetryNode(nodes: PriorNodeExecution[]): PriorNodeExecution | undefined {
  return nodes.find(node => {
    if (node.status === 'success' || node.status === 'completed') {
      const nodeType = String(node.node_type || '')
      if (nodeType === 'http_request') {
        const input = node.input && typeof node.input === 'object' ? node.input as Record<string, unknown> : {}
        return !['GET', 'HEAD', 'OPTIONS'].includes(String(input.method || input.httpMethod || 'GET').toUpperCase())
      }
      if (nodeType === 'zendesk_ticket' || nodeType === 'freshdesk_ticket') {
        const input = node.input && typeof node.input === 'object' ? node.input as Record<string, unknown> : {}
        return String(input.operation || 'read_ticket') !== 'read_ticket'
      }
      if (nodeType === 'helpscout_conversation') {
        const input = node.input && typeof node.input === 'object' ? node.input as Record<string, unknown> : {}
        return String(input.operation || 'read_conversation') !== 'read_conversation'
      }
      if (nodeType === 'github') {
        const input = node.input && typeof node.input === 'object' ? node.input as Record<string, unknown> : {}
        return String(input.operation || 'read_pr_files') !== 'read_pr_files'
      }
      if (nodeType === 'spreadsheet') {
        const input = node.input && typeof node.input === 'object' ? node.input as Record<string, unknown> : {}
        return String(input.operation || 'read_rows') !== 'read_rows'
      }
      return !SAFE_COMPLETED_NODE_TYPES.has(nodeType)
    }
    const error = node.error && typeof node.error === 'object' ? node.error as Record<string, unknown> : {}
    return error.code === 'EXECUTION_OUTCOME_UNKNOWN'
      || error.code === 'PROVIDER_OUTCOME_UNKNOWN'
      || error.code === 'WORKER_CRASH_DURING_NODE'
      || error.outcome === 'unknown'
  })
}
