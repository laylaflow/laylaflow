import { get as getNodeExecutor } from './node-executor-registry'
import { runWithSafeRetries } from './safe-node-retry'
import { classifyNodeSideEffect } from './workflow-side-effects'

export const DEFAULT_TIMEOUT_MS = 300000 // 5 minutes

export type NodeExecutionResult = {
  output: Record<string, unknown>
  error?: { message: string; code?: string; stack?: string; retryable?: boolean }
  durationMs: number
  retryCount?: number
}

/**
 * Retry only explicitly safe HTTP reads. A generic POST/PUT/PATCH/DELETE or
 * provider action is never retried automatically because a timeout/5xx can
 * hide a committed side effect. Retries are bounded and abort-aware.
 */
export async function executeNodeWithSafeRetries(
  node: { id: string; type: string; data: Record<string, unknown> },
  context: Record<string, unknown>,
  credentialVault?: Record<string, unknown>,
  nodeTimeoutMs = DEFAULT_TIMEOUT_MS,
  executionSignal?: AbortSignal,
  executionIdForNode?: string,
  nodeExecutionId?: string,
  orgIdForNode?: string,
  projectIdForNode?: string,
  incomingNodeIds: string[] = [],
): Promise<NodeExecutionResult> {
  const isHttpRead = (node.type === 'http_request' || (node.type === 'action' && typeof node.data.url === 'string'))
    && ['GET', 'HEAD', 'OPTIONS'].includes(String(node.data.method || node.data.httpMethod || 'GET').toUpperCase())
  // Reads of any kind may be retried when the person asks; HTTP reads keep their built-in default of 3.
  const safeToRetry = isHttpRead || classifyNodeSideEffect({ type: node.type, data: node.data } as never).effect === 'external_read'
  const configuredRetries = Number(node.data.maxRetries ?? node.data.max_retries ?? (isHttpRead ? 3 : 0))
  const maxRetries = Number.isFinite(configuredRetries) ? Math.max(0, Math.min(3, Math.trunc(configuredRetries))) : 0

  return runWithSafeRetries({
    safeToRetry,
    maxRetries,
    signal: executionSignal,
    run: () => executeNode(node, context, credentialVault, nodeTimeoutMs, executionSignal, executionIdForNode, nodeExecutionId, orgIdForNode, projectIdForNode, incomingNodeIds),
  })
}

export async function executeNode(
  node: { id: string; type: string; data: Record<string, unknown> },
  context: Record<string, unknown>,
  credentialVault?: Record<string, unknown>,
  nodeTimeoutMs = DEFAULT_TIMEOUT_MS,
  executionSignal?: AbortSignal,
  executionIdForNode?: string,
  nodeExecutionId?: string,
  orgIdForNode?: string,
  projectIdForNode?: string,
  incomingNodeIds: string[] = [],
): Promise<{ output: Record<string, unknown>; error?: { message: string; code?: string; stack?: string; retryable?: boolean }; durationMs: number }> {
  // Normalize legacy generic node types to real executors so saved workflows
  // do not silently point at node types the runtime cannot execute.
  let executableNode = node
  if (node.type === 'trigger') {
    executableNode = { ...node, type: node.data.path ? 'webhook_trigger' : 'manual_trigger' }
  } else if (node.type === 'action') {
    if (typeof node.data.url === 'string' && node.data.url) executableNode = { ...node, type: 'http_request' }
    else if (node.data.to !== undefined) executableNode = { ...node, type: 'gmail_send' }
    else if (node.data.channel !== undefined) executableNode = { ...node, type: 'slack_message' }
  } else if (node.type === 'transform') {
    if (node.data.variableName !== undefined) executableNode = { ...node, type: 'set_variable' }
    else if (node.data.expression !== undefined) executableNode = { ...node, type: 'formula' }
  } else if (node.type === 'wait') {
    const duration = Number(node.data.duration ?? 1000)
    const unit = String(node.data.unit || 'ms').toLowerCase()
    const seconds = unit === 's' || unit === 'sec' || unit === 'seconds' ? duration
      : unit === 'm' || unit === 'min' || unit === 'minutes' ? duration * 60
      : duration / 1000
    executableNode = { ...node, type: 'delay', data: { ...node.data, seconds } }
  }

  // Older saved RAG nodes were serialized as ai_agent with knowledgeBaseId.
  if (node.type === 'ai_agent' && node.data.knowledgeBaseId !== undefined) executableNode = { ...node, type: 'rag_query' }
  const executor = getNodeExecutor(executableNode.type)

  if (!executor) {
    return {
      output: {},
      error: { message: `No executor registered for node type: ${node.type}`, code: 'UNKNOWN_NODE_TYPE', retryable: false },
      durationMs: 0,
    }
  }

  const maxTimeout = Math.max(1000, Math.min(Number(nodeTimeoutMs) || DEFAULT_TIMEOUT_MS, 300000))
  const controller = new AbortController()
  const onExecutionAbort = () => controller.abort()
  if (executionSignal) {
    if (executionSignal.aborted) controller.abort()
    else executionSignal.addEventListener('abort', onExecutionAbort, { once: true })
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false

  try {
    const result = await Promise.race([
      executor.execute({ node: executableNode, context, credentialVault, signal: controller.signal, executionId: executionIdForNode, nodeExecutionId, orgId: orgIdForNode, projectId: projectIdForNode, incoming: incomingNodeIds.map(sourceId => ({ nodeId: sourceId, output: context[sourceId] })).filter(item => item.output && typeof item.output === 'object') as Array<{ nodeId: string; output: Record<string, unknown> }> }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          controller.abort()
          reject(new Error('Node execution timeout'))
        }, maxTimeout)
      }),
    ])

    return {
      output: result.output,
      error: result.error ? { ...result.error, retryable: result.error.retryable ?? false } : undefined,
      durationMs: result.durationMs,
    }
  } catch (err) {
    return {
      output: {},
      error: {
        message: err instanceof Error ? err.message : 'Node execution failed',
        code: timedOut || (err instanceof Error && err.message.includes('timeout')) ? 'TIMEOUT' : 'EXECUTION_ERROR',
        retryable: true,
      },
      durationMs: maxTimeout,
    }
  } finally {
    if (timer) clearTimeout(timer)
    executionSignal?.removeEventListener('abort', onExecutionAbort)
  }
}
