import { decryptJson, encryptJson } from '@/services/data-encryption'

export const AGENT_EXECUTION_SNAPSHOT_VERSION = 1 as const
export const AGENT_EXECUTION_SNAPSHOT_MAX_BYTES = 1_048_576

export type AgentSnapshotToolCall = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export type AgentSnapshotMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  toolCallId?: string
  toolName?: string
  toolCalls?: AgentSnapshotToolCall[]
}

export type AgentSnapshotUsage = {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  cacheReadInputTokens: number
  cacheWrite5mInputTokens: number
  cacheWrite1hInputTokens: number
  cacheWrite30mInputTokens: number
  cacheWrite12hInputTokens: number
  usageReported: boolean
  providerRequestIds: string[]
  pricingRegion?: string | null
  pricingTier?: string | null
  pricingRateType?: string | null
}

export type AgentExecutionSnapshotV1 = {
  version: typeof AGENT_EXECUTION_SNAPSHOT_VERSION
  runId: string
  orgId: string
  userId: string
  rootRunId: string
  parentRunId: string | null
  depth: number
  provider: 'openai' | 'anthropic' | 'local'
  /** Reference to an existing encrypted provider credential; never a key value. */
  providerCredentialId: string | null
  projectId: string | null
  credentialIds: string[]
  mcpServerIds: string[]
  /** Exact server-generated read-tool names this node may execute or delegate. */
  allowedToolNames?: string[]
  useMemory: boolean
  /** Memory rows are reloaded and re-authorized on every resume; note text is never checkpointed. */
  memoryIds?: string[]
  memoryContentHash?: string
  delegation: boolean
  model: string
  temperature: number
  maxTokens: number
  maxIterations: number
  /** Maximum token reservation associated with this node; the key itself is never persisted. */
  budgetTokens?: number
  enabledToolCount?: number
  /** Shared root-tree tool-call ceiling; null means no additional organization cap. */
  maxToolCalls?: number | null
  /** Absolute wall-clock deadline inherited from the root orchestration. */
  rootDeadlineAt?: number
  /** This node's own deadline, always bounded by rootDeadlineAt. */
  deadlineAt?: number
  messages: AgentSnapshotMessage[]
  completedToolCallIds: string[]
  usage?: AgentSnapshotUsage
  createdAt: string
  updatedAt: string
}

export class AgentSnapshotError extends Error {
  constructor(
    public readonly code: 'SNAPSHOT_INVALID' | 'SNAPSHOT_TOO_LARGE' | 'SNAPSHOT_ENCRYPTION_UNAVAILABLE' | 'SNAPSHOT_VERSION_UNSUPPORTED',
  ) {
    super(code)
    this.name = 'AgentSnapshotError'
  }
}

function snapshotContext(orgId: string, runId: string, version: number): string {
  return `laylaflow:agent-orchestration:v${version}:${orgId}:${runId}`
}

function assertNoSecretFields(value: unknown, depth = 0): void {
  if (depth > 32) throw new AgentSnapshotError('SNAPSHOT_INVALID')
  if (Array.isArray(value)) {
    if (value.length > 20_000) throw new AgentSnapshotError('SNAPSHOT_TOO_LARGE')
    for (const item of value) assertNoSecretFields(item, depth + 1)
    return
  }
  if (!value || typeof value !== 'object') return
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    // These fields are opaque database identifiers, not credential material.
    // They are required to revalidate access after a worker restart. Every
    // credential value, token, secret or session-bearing field remains denied.
    // Token budgets and usage counters are numbers, not secrets, but their names contain "token".
    const isSafeCredentialReference = key === 'providerCredentialId' || key === 'credentialIds' ||
      /^(maxTokens|promptTokens|completionTokens|totalTokens|cache[A-Za-z0-9]*InputTokens)$/.test(key)
    if (!isSafeCredentialReference && /(?:api.?key|token|secret|password|authorization|credential|cookie|session)/i.test(key)) {
      throw new AgentSnapshotError('SNAPSHOT_INVALID')
    }
    assertNoSecretFields(child, depth + 1)
  }
}

export function assertAgentSnapshotSafeData(value: unknown): void {
  assertNoSecretFields(value)
}

function validateSnapshot(value: unknown, expected: { orgId: string; runId: string }): AgentExecutionSnapshotV1 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AgentSnapshotError('SNAPSHOT_INVALID')
  const snapshot = value as Record<string, unknown>
  if (snapshot.version !== AGENT_EXECUTION_SNAPSHOT_VERSION) {
    throw new AgentSnapshotError('SNAPSHOT_VERSION_UNSUPPORTED')
  }
  if (snapshot.orgId !== expected.orgId || snapshot.runId !== expected.runId ||
      typeof snapshot.userId !== 'string' || !snapshot.userId.length || snapshot.userId.length > 200 ||
      typeof snapshot.rootRunId !== 'string' || !snapshot.rootRunId.length || snapshot.rootRunId.length > 200 ||
      !(snapshot.parentRunId === null || (typeof snapshot.parentRunId === 'string' && snapshot.parentRunId.length > 0 && snapshot.parentRunId.length <= 200)) ||
      typeof snapshot.model !== 'string' || !snapshot.model.length || snapshot.model.length > 200 ||
      !['openai', 'anthropic', 'local'].includes(String(snapshot.provider)) ||
      !(snapshot.providerCredentialId === null || (typeof snapshot.providerCredentialId === 'string' && snapshot.providerCredentialId.length > 0 && snapshot.providerCredentialId.length <= 200)) ||
      !(snapshot.projectId === null || (typeof snapshot.projectId === 'string' && snapshot.projectId.length > 0 && snapshot.projectId.length <= 200)) ||
      !Array.isArray(snapshot.credentialIds) || snapshot.credentialIds.length > 10 || snapshot.credentialIds.some((id) => typeof id !== 'string' || !id.length || id.length > 200) || new Set(snapshot.credentialIds).size !== snapshot.credentialIds.length ||
      !Array.isArray(snapshot.mcpServerIds) || snapshot.mcpServerIds.length > 5 || snapshot.mcpServerIds.some((id) => typeof id !== 'string' || !id.length || id.length > 200) || new Set(snapshot.mcpServerIds).size !== snapshot.mcpServerIds.length ||
      (snapshot.allowedToolNames !== undefined && (!Array.isArray(snapshot.allowedToolNames) || snapshot.allowedToolNames.length > 64 || snapshot.allowedToolNames.some((name) => typeof name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(name)) || new Set(snapshot.allowedToolNames).size !== snapshot.allowedToolNames.length)) ||
      typeof snapshot.useMemory !== 'boolean' || typeof snapshot.delegation !== 'boolean' ||
      (snapshot.memoryIds !== undefined && (!Array.isArray(snapshot.memoryIds) || snapshot.memoryIds.length > 8 || snapshot.memoryIds.some((id) => typeof id !== 'string' || !id.length || id.length > 200) || new Set(snapshot.memoryIds).size !== snapshot.memoryIds.length)) ||
      (snapshot.memoryContentHash !== undefined && (typeof snapshot.memoryContentHash !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot.memoryContentHash))) ||
      (snapshot.credentialIds.length > 0 && !snapshot.projectId) ||
      !Array.isArray(snapshot.messages) || snapshot.messages.length > 64 ||
      !Array.isArray(snapshot.completedToolCallIds) || snapshot.completedToolCallIds.length > 500 ||
      !Number.isInteger(snapshot.depth) || Number(snapshot.depth) < 0 || Number(snapshot.depth) > 2 ||
      (Number(snapshot.depth) === 0 && (snapshot.rootRunId !== snapshot.runId || snapshot.parentRunId !== null)) ||
      (Number(snapshot.depth) > 0 && (snapshot.rootRunId === snapshot.runId || snapshot.parentRunId === null)) ||
      !Number.isInteger(snapshot.maxIterations) || Number(snapshot.maxIterations) < 1 || Number(snapshot.maxIterations) > 20 ||
      !Number.isInteger(snapshot.maxTokens) || Number(snapshot.maxTokens) < 1 || Number(snapshot.maxTokens) > 16384 ||
      (snapshot.budgetTokens !== undefined && (!Number.isSafeInteger(snapshot.budgetTokens) || Number(snapshot.budgetTokens) < 1 || Number(snapshot.budgetTokens) > 327680)) ||
      (snapshot.enabledToolCount !== undefined && (!Number.isInteger(snapshot.enabledToolCount) || Number(snapshot.enabledToolCount) < 0 || Number(snapshot.enabledToolCount) > 100)) ||
      (snapshot.maxToolCalls !== undefined && !(snapshot.maxToolCalls === null || (Number.isInteger(snapshot.maxToolCalls) && Number(snapshot.maxToolCalls) >= 1 && Number(snapshot.maxToolCalls) <= 140))) ||
      (snapshot.rootDeadlineAt !== undefined && (!Number.isSafeInteger(snapshot.rootDeadlineAt) || Number(snapshot.rootDeadlineAt) <= 0)) ||
      (snapshot.deadlineAt !== undefined && (!Number.isSafeInteger(snapshot.deadlineAt) || Number(snapshot.deadlineAt) <= 0 || (snapshot.rootDeadlineAt !== undefined && Number(snapshot.deadlineAt) > Number(snapshot.rootDeadlineAt)))) ||
      typeof snapshot.temperature !== 'number' || !Number.isFinite(snapshot.temperature) ||
      snapshot.temperature < 0 || snapshot.temperature > 2) {
    throw new AgentSnapshotError('SNAPSHOT_INVALID')
  }
  const seenToolCallIds = new Set<string>()
  const observedToolCallIds = new Set<string>()
  for (const message of snapshot.messages) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) throw new AgentSnapshotError('SNAPSHOT_INVALID')
    const item = message as Record<string, unknown>
    if (!['system', 'user', 'assistant', 'tool'].includes(String(item.role)) ||
        typeof item.content !== 'string' || item.content.length > 200_000 ||
        (item.toolCallId !== undefined && (typeof item.toolCallId !== 'string' || item.toolCallId.length > 200)) ||
        (item.toolName !== undefined && (typeof item.toolName !== 'string' || item.toolName.length > 128)) ||
        (item.toolCalls !== undefined && (!Array.isArray(item.toolCalls) || item.toolCalls.length > 8))) {
      throw new AgentSnapshotError('SNAPSHOT_INVALID')
    }
    if (item.role === 'tool') {
      if (typeof item.toolCallId !== 'string' || !seenToolCallIds.has(item.toolCallId) || observedToolCallIds.has(item.toolCallId)) {
        throw new AgentSnapshotError('SNAPSHOT_INVALID')
      }
      observedToolCallIds.add(item.toolCallId)
    } else if (item.toolCallId !== undefined) {
      throw new AgentSnapshotError('SNAPSHOT_INVALID')
    }
    if (item.role !== 'assistant' && item.toolCalls !== undefined) throw new AgentSnapshotError('SNAPSHOT_INVALID')
    for (const rawCall of (item.toolCalls || []) as unknown[]) {
      if (!rawCall || typeof rawCall !== 'object' || Array.isArray(rawCall)) throw new AgentSnapshotError('SNAPSHOT_INVALID')
      const call = rawCall as Record<string, unknown>
      const fn = call.function as Record<string, unknown> | null
      if (typeof call.id !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(call.id) || seenToolCallIds.has(call.id) ||
          call.type !== 'function' || !fn || typeof fn.name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(fn.name) ||
          typeof fn.arguments !== 'string' || Buffer.byteLength(fn.arguments, 'utf8') > 32_768) {
        throw new AgentSnapshotError('SNAPSHOT_INVALID')
      }
      let parsedArguments: unknown
      try { parsedArguments = JSON.parse(fn.arguments) }
      catch { throw new AgentSnapshotError('SNAPSHOT_INVALID') }
      if (!parsedArguments || typeof parsedArguments !== 'object' || Array.isArray(parsedArguments)) {
        throw new AgentSnapshotError('SNAPSHOT_INVALID')
      }
      assertNoSecretFields(parsedArguments)
      seenToolCallIds.add(call.id)
    }
    if (item.role === 'tool') {
      try { assertNoSecretFields(JSON.parse(item.content)) }
      catch (error) {
        if (error instanceof AgentSnapshotError) throw error
      }
    }
  }
  const completedIds = snapshot.completedToolCallIds as unknown[]
  if (completedIds.some(id => typeof id !== 'string' || !observedToolCallIds.has(id)) ||
      new Set(completedIds).size !== completedIds.length || completedIds.length !== observedToolCallIds.size) {
    throw new AgentSnapshotError('SNAPSHOT_INVALID')
  }
  if (snapshot.usage !== undefined) {
    const usage = snapshot.usage as Record<string, unknown>
    const numeric = ['promptTokens','completionTokens','totalTokens','cacheReadInputTokens','cacheWrite5mInputTokens','cacheWrite1hInputTokens','cacheWrite30mInputTokens','cacheWrite12hInputTokens']
    if (!usage || typeof usage !== 'object' || numeric.some(key => !Number.isSafeInteger(usage[key]) || Number(usage[key]) < 0) ||
        typeof usage.usageReported !== 'boolean' || !Array.isArray(usage.providerRequestIds) ||
        usage.providerRequestIds.length > 100 || usage.providerRequestIds.some(id => typeof id !== 'string' || id.length > 200)) {
      throw new AgentSnapshotError('SNAPSHOT_INVALID')
    }
  }
  assertNoSecretFields(snapshot)
  return snapshot as unknown as AgentExecutionSnapshotV1
}

/** Encrypt a complete, versioned conversation checkpoint. API credentials are structurally excluded. */
export function sealAgentExecutionSnapshot(snapshot: AgentExecutionSnapshotV1): string {
  const validated = validateSnapshot(snapshot, { orgId: snapshot.orgId, runId: snapshot.runId })
  const serialized = JSON.stringify(validated)
  if (Buffer.byteLength(serialized, 'utf8') > AGENT_EXECUTION_SNAPSHOT_MAX_BYTES) {
    throw new AgentSnapshotError('SNAPSHOT_TOO_LARGE')
  }
  try {
    return encryptJson(validated, snapshotContext(snapshot.orgId, snapshot.runId, snapshot.version))
  } catch {
    // Missing/invalid encryption configuration is a hard failure: never fall back to plaintext.
    throw new AgentSnapshotError('SNAPSHOT_ENCRYPTION_UNAVAILABLE')
  }
}

/** Decrypt only for the exact tenant/run identity and a supported schema version. */
export function openAgentExecutionSnapshot(
  ciphertext: string,
  expected: { orgId: string; runId: string; version: number },
): AgentExecutionSnapshotV1 {
  if (typeof ciphertext !== 'string' || ciphertext.length > AGENT_EXECUTION_SNAPSHOT_MAX_BYTES * 2 + 4096) {
    throw new AgentSnapshotError('SNAPSHOT_TOO_LARGE')
  }
  if (expected.version !== AGENT_EXECUTION_SNAPSHOT_VERSION) {
    throw new AgentSnapshotError('SNAPSHOT_VERSION_UNSUPPORTED')
  }
  try {
    const decoded = decryptJson(ciphertext, snapshotContext(expected.orgId, expected.runId, expected.version))
    const snapshot = validateSnapshot(decoded, expected)
    if (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > AGENT_EXECUTION_SNAPSHOT_MAX_BYTES) {
      throw new AgentSnapshotError('SNAPSHOT_TOO_LARGE')
    }
    return snapshot
  } catch (error) {
    if (error instanceof AgentSnapshotError) throw error
    throw new AgentSnapshotError('SNAPSHOT_ENCRYPTION_UNAVAILABLE')
  }
}
