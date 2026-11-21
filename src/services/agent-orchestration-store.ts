import { supabaseAdmin } from '@/lib/db'
import {
  sealAgentExecutionSnapshot,
  openAgentExecutionSnapshot,
  type AgentExecutionSnapshotV1,
  type AgentSnapshotMessage,
} from '@/services/agent-orchestration-snapshot'
import type { ChatMessage } from '@/services/ai-orchestrator'

export type AgentOrchestrationState =
  | 'queued' | 'running' | 'waiting_for_credentials' | 'waiting_for_review' | 'waiting_for_children'
  | 'completed' | 'failed' | 'cancelled' | 'provider_outcome_unknown'

export type AgentProviderCallState = 'idle' | 'in_flight' | 'succeeded' | 'failed' | 'unknown'

export type AgentOrchestrationLease = {
  runId: string
  orgId: string
  userId: string
  rootRunId: string
  parentRunId: string | null
  depth: number
  snapshotVersion: number
  snapshotCiphertext: string
  checkpointSeq: number
  leaseToken: string
  leaseGeneration: number
  attempt: number
}

export class AgentOrchestrationError extends Error {
  constructor(
    public readonly code:
      | 'INVALID_INPUT'
      | 'PERSISTENCE_UNAVAILABLE'
      | 'LEASE_FENCED'
      | 'SNAPSHOT_REQUIRED'
      | 'NODE_CONFLICT'
      | 'CANCEL_REQUESTED',
  ) {
    super(code)
    this.name = 'AgentOrchestrationError'
  }
}

function validId(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\u0000-\u001f]/.test(value)
}

/** Creates one node in the persisted execution tree. The encrypted payload is tenant/run-bound. */
export async function enqueueAgentOrchestrationNode(input: {
  snapshot: AgentExecutionSnapshotV1
  rootRunId: string
  parentRunId: string | null
}): Promise<void> {
  const snapshot = input.snapshot
  if (!validId(snapshot.runId) || !validId(snapshot.orgId) || !validId(snapshot.userId) ||
      !validId(input.rootRunId) || (input.parentRunId !== null && !validId(input.parentRunId)) ||
      snapshot.depth < 0 || snapshot.depth > 2 ||
      !Number.isSafeInteger(snapshot.deadlineAt) || snapshot.deadlineAt! <= 0 ||
      snapshot.rootRunId !== input.rootRunId ||
      (snapshot.depth === 0 ? snapshot.runId !== input.rootRunId || input.parentRunId !== null
        : snapshot.parentRunId !== input.parentRunId || snapshot.runId === input.rootRunId)) {
    throw new AgentOrchestrationError('INVALID_INPUT')
  }

  const snapshotCiphertext = sealAgentExecutionSnapshot(snapshot)
  const { error } = await supabaseAdmin.from('agent_orchestration_nodes').insert({
    run_id: snapshot.runId,
    org_id: snapshot.orgId,
    user_id: snapshot.userId,
    root_run_id: input.rootRunId,
    parent_run_id: input.parentRunId,
    depth: snapshot.depth,
    deadline_at: new Date(snapshot.deadlineAt!).toISOString(),
    state: 'queued',
    snapshot_version: snapshot.version,
    snapshot_ciphertext: snapshotCiphertext,
    checkpoint_seq: 0,
    provider_call_state: 'idle',
  })
  if (error) {
    if (error.code === '23505') throw new AgentOrchestrationError('NODE_CONFLICT')
    throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  }
}

/** Inserts a child only while its parent lease is current; duplicate deterministic IDs are surfaced. */
export async function enqueueAgentOrchestrationChildNode(input: {
  snapshot: AgentExecutionSnapshotV1
  rootRunId: string
  parentLease: AgentOrchestrationLease
  workerId: string
}): Promise<void> {
  const snapshot = input.snapshot
  if (!validId(snapshot.runId) || snapshot.parentRunId !== input.parentLease.runId ||
      snapshot.orgId !== input.parentLease.orgId || snapshot.userId !== input.parentLease.userId ||
      snapshot.rootRunId !== input.rootRunId || snapshot.depth !== input.parentLease.depth + 1 || snapshot.depth > 2 ||
      !Number.isSafeInteger(snapshot.deadlineAt) || snapshot.deadlineAt! <= 0 ||
      input.rootRunId !== input.parentLease.rootRunId || !validId(input.workerId)) {
    throw new AgentOrchestrationError('INVALID_INPUT')
  }
  const ciphertext = sealAgentExecutionSnapshot(snapshot)
  const { error } = await supabaseAdmin.rpc('enqueue_agent_orchestration_child', {
    p_run_id: snapshot.runId,
    p_org_id: snapshot.orgId,
    p_user_id: snapshot.userId,
    p_root_run_id: input.rootRunId,
    p_parent_run_id: input.parentLease.runId,
    p_depth: snapshot.depth,
    p_snapshot_version: snapshot.version,
    p_snapshot_ciphertext: ciphertext,
    p_deadline_at: new Date(snapshot.deadlineAt!).toISOString(),
    p_worker_id: input.workerId,
    p_lease_token: input.parentLease.leaseToken,
    p_lease_generation: input.parentLease.leaseGeneration,
  })
  if (error) {
    if (error.code === '23505') throw new AgentOrchestrationError('NODE_CONFLICT')
    if (error.code === '40001' || String(error.message || '').includes('LEASE_FENCED')) {
      throw new AgentOrchestrationError('LEASE_FENCED')
    }
    throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  }
}

export async function claimAgentOrchestrationNode(workerId: string, leaseSeconds = 60): Promise<AgentOrchestrationLease | null> {
  if (!validId(workerId) || leaseSeconds < 10 || leaseSeconds > 300 || !Number.isInteger(leaseSeconds)) {
    throw new AgentOrchestrationError('INVALID_INPUT')
  }
  const { data, error } = await supabaseAdmin.rpc('claim_agent_orchestration_node', {
    p_worker_id: workerId,
    p_lease_seconds: leaseSeconds,
  })
  if (error) throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  const row = Array.isArray(data) ? data[0] : null
  if (!row) return null
  if (!row.snapshot_ciphertext || !row.lease_token) throw new AgentOrchestrationError('SNAPSHOT_REQUIRED')
  return {
    runId: String(row.run_id), orgId: String(row.org_id), userId: String(row.user_id),
    rootRunId: String(row.root_run_id), parentRunId: row.parent_run_id ? String(row.parent_run_id) : null,
    depth: Number(row.depth), snapshotVersion: Number(row.snapshot_version),
    snapshotCiphertext: String(row.snapshot_ciphertext), checkpointSeq: Number(row.checkpoint_seq),
    leaseToken: String(row.lease_token), leaseGeneration: Number(row.lease_generation), attempt: Number(row.attempt),
  }
}

/** Decrypts a claimed lease and rechecks every row identity against the authenticated DB lease. */
export function openAgentOrchestrationLeaseSnapshot(lease: AgentOrchestrationLease): AgentExecutionSnapshotV1 {
  const snapshot = openAgentExecutionSnapshot(lease.snapshotCiphertext, {
    orgId: lease.orgId,
    runId: lease.runId,
    version: lease.snapshotVersion,
  })
  if (snapshot.userId !== lease.userId || snapshot.rootRunId !== lease.rootRunId ||
      snapshot.parentRunId !== lease.parentRunId || snapshot.depth !== lease.depth) {
    throw new AgentOrchestrationError('SNAPSHOT_REQUIRED')
  }
  return snapshot
}

/**
 * Open the lease snapshot and return it with authorization info, for use
 * by the executor when resuming an orchestration node. This is a pure
 * convenience wrapper around openAgentOrchestrationLeaseSnapshot that
 * packages the snapshot and the provider credential id together.
 */
export async function prepareAgentOrchestrationLeaseForResume(lease: AgentOrchestrationLease): Promise<{
  snapshot: AgentExecutionSnapshotV1
  authorization: { providerCredentialId: string | null }
}> {
  const snapshot = openAgentOrchestrationLeaseSnapshot(lease)
  return {
    snapshot,
    authorization: { providerCredentialId: snapshot.providerCredentialId ?? null },
  }
}

export async function heartbeatAgentOrchestrationLease(input: {
  runId: string; workerId: string; leaseToken: string; leaseGeneration: number; leaseSeconds?: number
}): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc('heartbeat_agent_orchestration_lease', {
    p_run_id: input.runId, p_worker_id: input.workerId, p_lease_token: input.leaseToken,
    p_lease_generation: input.leaseGeneration, p_lease_seconds: input.leaseSeconds ?? 60,
  })
  if (error) throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  return data === true
}

/** Persist only after an explicit safe boundary; SQL checks the current fencing token and generation. */
export async function checkpointAgentOrchestrationNode(input: {
  runId: string; workerId: string; leaseToken: string; leaseGeneration: number
  snapshot: AgentExecutionSnapshotV1
  checkpointKind: 'before_provider_call' | 'after_provider_response' | 'after_tool_result' | 'parent_join'
  providerCallState: AgentProviderCallState
}): Promise<number> {
  if (input.snapshot.runId !== input.runId) throw new AgentOrchestrationError('INVALID_INPUT')
  const ciphertext = sealAgentExecutionSnapshot(input.snapshot)
  const { data, error } = await supabaseAdmin.rpc('checkpoint_agent_orchestration_node', {
    p_run_id: input.runId, p_worker_id: input.workerId, p_lease_token: input.leaseToken,
    p_lease_generation: input.leaseGeneration, p_snapshot_version: input.snapshot.version,
    p_snapshot_ciphertext: ciphertext, p_checkpoint_kind: input.checkpointKind,
    p_provider_call_state: input.providerCallState,
  })
  if (error) {
    if (error.code === '40001' || String(error.message || '').includes('LEASE_FENCED')) {
      throw new AgentOrchestrationError('LEASE_FENCED')
    }
    throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  }
  return Number(data)
}

/** Restores the validated encrypted checkpoint into the provider's conversation shape. */
export function restoreAgentOrchestrationMessages(snapshot: AgentExecutionSnapshotV1): ChatMessage[] {
  return snapshot.messages.map(message => ({
    role: message.role,
    content: message.content,
    ...(message.toolCallId ? { tool_call_id: message.toolCallId } : {}),
    ...(message.toolCalls?.length ? {
      tool_calls: message.toolCalls.map(call => ({
        id: call.id,
        type: 'function' as const,
        function: { name: call.function.name, arguments: call.function.arguments },
      })),
    } : {}),
  }))
}

/**
 * Adapts the live ReAct state to the encrypted, lease-fenced checkpoint store.
 * Tool arguments and observations are stored only inside the authenticated
 * snapshot envelope. The durable executor must supply read-only/idempotent
 * tools; a tool whose effect is not known to be idempotent is not resumable.
 */
export function createAgentOrchestrationCheckpointHandler(input: {
  workerId: string
  lease: AgentOrchestrationLease
  snapshot: AgentExecutionSnapshotV1
}): (checkpoint: {
  messages: ChatMessage[]
  checkpointKind: 'before_provider_call' | 'after_provider_response' | 'after_tool_result'
  providerCallState: 'in_flight' | 'succeeded'
  usage: NonNullable<AgentExecutionSnapshotV1['usage']>
}) => Promise<void> {
  // Keep the original prompt separate from the worker-only rehydrated memory context.
  // Every durable checkpoint stores only this base prompt plus model/tool progress.
  const baseSystemContent = input.snapshot.messages.find(message => message.role === 'system')?.content
  const baseUserContent = input.snapshot.messages.find(message => message.role === 'user')?.content
  return async checkpoint => {
    if (input.snapshot.runId !== input.lease.runId || input.snapshot.orgId !== input.lease.orgId ||
        input.snapshot.userId !== input.lease.userId || input.snapshot.rootRunId !== input.lease.rootRunId ||
        input.snapshot.parentRunId !== input.lease.parentRunId || input.snapshot.depth !== input.lease.depth) {
      throw new AgentOrchestrationError('SNAPSHOT_REQUIRED')
    }
    const messages: AgentSnapshotMessage[] = checkpoint.messages.map(message => {
      if (typeof message.content !== 'string') throw new AgentOrchestrationError('INVALID_INPUT')
      return {
        role: message.role,
        content: message.content,
        ...(message.tool_call_id ? { toolCallId: message.tool_call_id } : {}),
        ...(message.tool_calls?.length ? {
          toolCalls: message.tool_calls.map(call => ({
            id: call.id,
            type: 'function' as const,
            function: { name: call.function.name, arguments: call.function.arguments },
          })),
        } : {}),
      }
    })
    let systemPromptRestored = false
    let userPromptRestored = false
    for (const message of messages) {
      if (!systemPromptRestored && message.role === 'system' && baseSystemContent !== undefined) {
        message.content = baseSystemContent
        systemPromptRestored = true
      } else if (!userPromptRestored && message.role === 'user' && baseUserContent !== undefined) {
        message.content = baseUserContent
        userPromptRestored = true
      }
    }
    const nextSnapshot: AgentExecutionSnapshotV1 = {
      ...input.snapshot,
      messages,
      completedToolCallIds: messages.flatMap(message => message.role === 'tool' && message.toolCallId ? [message.toolCallId] : []),
      usage: checkpoint.usage,
      updatedAt: new Date().toISOString(),
    }
    await checkpointAgentOrchestrationNode({
      runId: input.lease.runId,
      workerId: input.workerId,
      leaseToken: input.lease.leaseToken,
      leaseGeneration: input.lease.leaseGeneration,
      snapshot: nextSnapshot,
      checkpointKind: checkpoint.checkpointKind,
      providerCallState: checkpoint.providerCallState,
    })
    Object.assign(input.snapshot, nextSnapshot)
  }
}

export async function transitionAgentOrchestrationNode(input: {
  runId: string; workerId: string; leaseToken: string; leaseGeneration: number
  state: Exclude<AgentOrchestrationState, 'running'>
  errorCode?: string
}): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc('transition_agent_orchestration_node', {
    p_run_id: input.runId, p_worker_id: input.workerId, p_lease_token: input.leaseToken,
    p_lease_generation: input.leaseGeneration, p_next_state: input.state,
    p_error_code: input.errorCode ?? null,
  })
  if (error) throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  return data === true
}

/** Atomically reserves one root-tree tool call; retries with the same call id are idempotent. */
export async function consumeAgentOrchestrationToolCall(input: {
  rootRunId: string
  runId: string
  orgId: string
  userId: string
  workerId: string
  leaseToken: string
  leaseGeneration: number
  toolCallId: string
  maxToolCalls: number | null
}): Promise<boolean> {
  if (!validId(input.rootRunId) || !validId(input.runId) || !validId(input.workerId) ||
      !validId(input.toolCallId) || (input.maxToolCalls !== null &&
      (!Number.isInteger(input.maxToolCalls) || input.maxToolCalls < 1 || input.maxToolCalls > 140))) {
    throw new AgentOrchestrationError('INVALID_INPUT')
  }
  const { data, error } = await supabaseAdmin.rpc('consume_agent_orchestration_tool_call', {
    p_root_run_id: input.rootRunId,
    p_run_id: input.runId,
    p_org_id: input.orgId,
    p_user_id: input.userId,
    p_tool_call_id: input.toolCallId,
    p_worker_id: input.workerId,
    p_lease_token: input.leaseToken,
    p_lease_generation: input.leaseGeneration,
    p_max_tool_calls: input.maxToolCalls,
  })
  if (error) {
    if (error.code === '40001' || String(error.message || '').includes('LEASE_FENCED')) {
      throw new AgentOrchestrationError('LEASE_FENCED')
    }
    throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  }
  return data === true
}

export type AgentOrchestrationChildNode = {
  runId: string
  state: AgentOrchestrationState
  snapshotVersion: number
  snapshotCiphertext: string | null
  lastErrorCode: string | null
}

/** Read one child result only while the supplied parent lease remains current. */
export async function readAgentOrchestrationChildNode(input: {
  parentRunId: string
  childRunId: string
  orgId: string
  userId: string
  workerId: string
  leaseToken: string
  leaseGeneration: number
}): Promise<AgentOrchestrationChildNode | null> {
  const { data, error } = await supabaseAdmin.rpc('read_agent_orchestration_child_node', {
    p_parent_run_id: input.parentRunId,
    p_child_run_id: input.childRunId,
    p_org_id: input.orgId,
    p_user_id: input.userId,
    p_worker_id: input.workerId,
    p_lease_token: input.leaseToken,
    p_lease_generation: input.leaseGeneration,
  })
  if (error) {
    if (error.code === '40001' || String(error.message || '').includes('LEASE_FENCED')) {
      throw new AgentOrchestrationError('LEASE_FENCED')
    }
    throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  }
  const row = Array.isArray(data) ? data[0] : null
  if (!row) return null
  if (typeof row.run_id !== 'string' || typeof row.state !== 'string' ||
      !Number.isInteger(Number(row.snapshot_version))) {
    throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  }
  return {
    runId: row.run_id,
    state: row.state as AgentOrchestrationState,
    snapshotVersion: Number(row.snapshot_version),
    snapshotCiphertext: typeof row.snapshot_ciphertext === 'string' ? row.snapshot_ciphertext : null,
    lastErrorCode: typeof row.last_error_code === 'string' ? row.last_error_code : null,
  }
}

export async function requestAgentOrchestrationCancellation(input: {
  runId: string; orgId: string; userId: string
}): Promise<boolean> {
  if (!validId(input.runId) || !validId(input.orgId) || !validId(input.userId)) {
    throw new AgentOrchestrationError('INVALID_INPUT')
  }
  const { data, error } = await supabaseAdmin.rpc('request_agent_orchestration_cancel', {
    p_run_id: input.runId, p_org_id: input.orgId, p_user_id: input.userId,
  })
  if (error) throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  return Number(data) > 0
}

export type { AgentExecutionSnapshotV1, AgentSnapshotMessage }


export type AgentOrchestrationSummary = {
  runId: string
  rootRunId: string
  parentRunId: string | null
  depth: number
  state: AgentOrchestrationState
  checkpointSeq: number
  checkpointKind: string | null
  providerCallState: AgentProviderCallState
  attempt: number
  leaseExpiresAt: string | null
  lastErrorCode: string | null
  createdAt: string
  updatedAt: string
  finishedAt: string | null
  canCancel: boolean
}

/** Returns metadata only; encrypted snapshots and lease secrets never cross the API boundary. */
export async function listAgentOrchestrationNodes(input: {
  orgId: string
  userId: string
  isAdmin: boolean
  limit?: number
}): Promise<AgentOrchestrationSummary[]> {
  if (!validId(input.orgId) || !validId(input.userId)) throw new AgentOrchestrationError('INVALID_INPUT')
  const limit = Math.max(1, Math.min(100, Math.trunc(input.limit ?? 50)))
  let query = supabaseAdmin.from('agent_orchestration_nodes')
    .select('run_id,root_run_id,parent_run_id,user_id,depth,state,checkpoint_seq,checkpoint_kind,provider_call_state,attempt,lease_expires_at,last_error_code,created_at,updated_at,finished_at')
    .eq('org_id', input.orgId)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (!input.isAdmin) query = query.eq('user_id', input.userId)
  const { data, error } = await query
  if (error) throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  return (data || []).map((row) => ({
    runId: String(row.run_id), rootRunId: String(row.root_run_id),
    parentRunId: row.parent_run_id ? String(row.parent_run_id) : null,
    depth: Number(row.depth), state: row.state as AgentOrchestrationState,
    checkpointSeq: Number(row.checkpoint_seq), checkpointKind: row.checkpoint_kind ? String(row.checkpoint_kind) : null,
    providerCallState: row.provider_call_state as AgentProviderCallState, attempt: Number(row.attempt),
    leaseExpiresAt: row.lease_expires_at ? String(row.lease_expires_at) : null,
    lastErrorCode: row.last_error_code ? String(row.last_error_code) : null,
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    finishedAt: row.finished_at ? String(row.finished_at) : null,
    canCancel: String(row.user_id) === input.userId,
  }))
}


export type AgentOrchestrationResult = {
  runId: string
  rootRunId: string
  parentRunId: string | null
  depth: number
  state: AgentOrchestrationState
  lastErrorCode: string | null
  finalAnswer: string | null
  totalTokens: NonNullable<AgentExecutionSnapshotV1['usage']> | null
  toolCount: number
  enabledToolCount: number
}

/** Returns only a completed final answer, never the encrypted checkpoint or lease secrets. */
export async function getAgentOrchestrationResult(input: {
  runId: string
  orgId: string
  userId: string
  isAdmin: boolean
}): Promise<AgentOrchestrationResult | null> {
  if (!validId(input.runId) || !validId(input.orgId) || !validId(input.userId)) {
    throw new AgentOrchestrationError('INVALID_INPUT')
  }
  let query = supabaseAdmin.from('agent_orchestration_nodes')
    .select('run_id,root_run_id,parent_run_id,depth,user_id,state,snapshot_version,snapshot_ciphertext,last_error_code')
    .eq('run_id', input.runId).eq('org_id', input.orgId)
  if (!input.isAdmin) query = query.eq('user_id', input.userId)
  const { data, error } = await query.maybeSingle()
  if (error) throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  if (!data) return null
  let finalAnswer: string | null = null
  let totalTokens: NonNullable<AgentExecutionSnapshotV1['usage']> | null = null
  let toolCount = 0
  let enabledToolCount = 0
  if (data.state === 'completed' && typeof data.snapshot_ciphertext === 'string') {
    const snapshot = openAgentExecutionSnapshot(data.snapshot_ciphertext, {
      orgId: input.orgId,
      runId: input.runId,
      version: Number(data.snapshot_version),
    })
    if (snapshot.rootRunId !== String(data.root_run_id) ||
        snapshot.parentRunId !== (data.parent_run_id ? String(data.parent_run_id) : null) ||
        snapshot.depth !== Number(data.depth) || snapshot.userId !== String(data.user_id)) {
      throw new AgentOrchestrationError('SNAPSHOT_REQUIRED')
    }
    const final = [...snapshot.messages].reverse().find(message => message.role === 'assistant' && !message.toolCalls?.length)
    finalAnswer = final?.content ?? null
    totalTokens = snapshot.usage ?? null
    toolCount = snapshot.messages.reduce((count, message) => count + (message.toolCalls?.length ?? 0), 0)
    enabledToolCount = snapshot.enabledToolCount ?? 0
  }
  return {
    runId: String(data.run_id),
    rootRunId: String(data.root_run_id),
    parentRunId: data.parent_run_id ? String(data.parent_run_id) : null,
    depth: Number(data.depth),
    state: data.state as AgentOrchestrationState,
    lastErrorCode: data.last_error_code ? String(data.last_error_code) : null,
    finalAnswer,
    totalTokens,
    toolCount,
    enabledToolCount,
  }
}

export type AgentOrchestrationTerminalNode = {
  runId: string
  orgId: string
  userId: string
  rootRunId: string
  parentRunId: string | null
  depth: number
  state: AgentOrchestrationState
  snapshotVersion: number
  snapshotCiphertext: string
  lastErrorCode: string | null
}

/** Finds terminal nodes whose agent audit/budget finalization did not commit. */
export async function listAgentOrchestrationUnfinalizedTerminalNodes(limit = 100, minAgeMs = 15_000): Promise<AgentOrchestrationTerminalNode[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000 || !Number.isInteger(minAgeMs) || minAgeMs < 0 || minAgeMs > 300_000) throw new AgentOrchestrationError('INVALID_INPUT')
  const { data, error } = await supabaseAdmin.from('agent_orchestration_nodes')
    .select('run_id,org_id,user_id,root_run_id,parent_run_id,depth,state,snapshot_version,snapshot_ciphertext,last_error_code')
    .in('state', ['completed','failed','cancelled','provider_outcome_unknown'])
    .is('audit_finalized_at', null)
    .lt('updated_at', new Date(Date.now() - minAgeMs).toISOString())
    .order('updated_at', { ascending: true })
    .limit(limit)
  if (error) throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  return (data || []).flatMap(row => {
    if (typeof row.snapshot_ciphertext !== 'string') return []
    return [{
      runId: String(row.run_id), orgId: String(row.org_id), userId: String(row.user_id),
      rootRunId: String(row.root_run_id), parentRunId: row.parent_run_id ? String(row.parent_run_id) : null,
      depth: Number(row.depth), state: row.state as AgentOrchestrationState, snapshotVersion: Number(row.snapshot_version),
      snapshotCiphertext: row.snapshot_ciphertext,
      lastErrorCode: row.last_error_code ? String(row.last_error_code) : null,
    }]
  })
}

export async function markAgentOrchestrationAuditFinalized(input: { runId: string; orgId: string }): Promise<void> {
  const { error } = await supabaseAdmin.from('agent_orchestration_nodes')
    .update({ audit_finalized_at: new Date().toISOString() })
    .eq('run_id', input.runId).eq('org_id', input.orgId)
    .in('state', ['completed','failed','cancelled','provider_outcome_unknown'])
    .is('audit_finalized_at', null)
  if (error) throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
}

export type AgentOrchestrationReconciliation = {
  requeued: number
  unknownOutcomes: number
  cancelled: number
  failed: number
}

/** Reconciles expired leases in bounded batches; safe checkpoints are requeued, never replaying in-flight calls. */
export async function reconcileAgentOrchestrationLeases(limit = 100): Promise<AgentOrchestrationReconciliation> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new AgentOrchestrationError('INVALID_INPUT')
  const { data: leaseData, error: leaseError } = await supabaseAdmin.rpc('reconcile_agent_orchestration_leases', { p_limit: limit })
  if (leaseError) throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  const leaseRow = Array.isArray(leaseData) ? leaseData[0] : leaseData
  if (!leaseRow || typeof leaseRow !== 'object') throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  const { data: deadlineData, error: deadlineError } = await supabaseAdmin.rpc('expire_agent_orchestration_deadlines', { p_batch: limit })
  if (deadlineError) throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  const deadlineRow = Array.isArray(deadlineData) ? deadlineData[0] : deadlineData
  if (!deadlineRow || typeof deadlineRow !== 'object') throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  const { data: wakeData, error: wakeError } = await supabaseAdmin.rpc('wake_waiting_agent_orchestration_parents', { p_limit: limit })
  if (wakeError) throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  const wakeCount = Number(wakeData)
  if (!Number.isSafeInteger(wakeCount) || wakeCount < 0) throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
  const count = (value: unknown) => {
    const number = Number(value)
    if (!Number.isSafeInteger(number) || number < 0) throw new AgentOrchestrationError('PERSISTENCE_UNAVAILABLE')
    return number
  }
  return {
    requeued: count(leaseRow.requeued) + wakeCount,
    unknownOutcomes: count(leaseRow.unknown_outcomes) + count(deadlineRow.unknown_outcomes),
    cancelled: count(leaseRow.cancelled) + count(deadlineRow.cancelled),
    failed: count(leaseRow.failed) + count(deadlineRow.failed),
  }
}
