// Shared node-executor contracts. `node-executor-registry.ts` re-exports these
// so existing importers of the registry keep working unchanged.

export interface NodeExecutor {
  type: string
  execute(input: NodeExecutorInput): Promise<NodeExecutorOutput>
}

export interface NodeExecutorInput {
  node: { id: string; type: string; data: Record<string, unknown> }
  context: Record<string, unknown>
  credentialVault?: Record<string, unknown>
  signal?: AbortSignal
  executionId?: string
  orgId?: string
  projectId?: string
  nodeExecutionId?: string
  incoming?: Array<{ nodeId: string; output: Record<string, unknown> }>
}

export interface NodeExecutorOutput {
  output: Record<string, unknown>
  error?: { message: string; code?: string; retryable?: boolean }
  durationMs: number
}
