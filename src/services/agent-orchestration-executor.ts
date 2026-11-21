import crypto from 'node:crypto'
import logger from '@/lib/logger'
import { supabaseAdmin } from '@/lib/db'
import { createAgentRun } from '@/services/agent-service'
import { buildReadOnlyAgentTools } from '@/services/agent-tool-broker'
import { buildMcpReadOnlyAgentTools } from '@/services/agent-mcp-tools'
import { loadAgentToolPolicy, type AgentToolPolicy } from '@/services/agent-tool-policy'
import { loadStoredProviderCredential } from '@/services/ai-fallback-credentials'
import { assertAgentRunActive, finishAgentRunAudit, startAgentRunAudit } from '@/services/agent-run-audit'
import { assertModelStillAllowed } from '@/services/ai-model-gate'
import { providerErrorCode } from '@/services/llm-provider-error'
import { createTraceRecorder } from '@/services/agent-run-trace'
import { MEMORY_SYSTEM_NOTE } from '@/services/agent-memory'
import { AGENT_RUN_DEADLINE_MS } from '@/services/agent-run-limits'
import { AgentChildPendingError, createDurableAgentDelegationTool } from '@/services/agent-orchestration-delegation'
import { revalidateAgentResumeAuthorization, prepareAgentOrchestrationLeaseForResume } from '@/services/agent-orchestration-authorization'
import {
  AgentOrchestrationError,
  claimAgentOrchestrationNode,
  consumeAgentOrchestrationToolCall,
  heartbeatAgentOrchestrationLease,
  createAgentOrchestrationCheckpointHandler,
  restoreAgentOrchestrationMessages,
  transitionAgentOrchestrationNode,
  markAgentOrchestrationAuditFinalized,
  type AgentOrchestrationLease,
} from '@/services/agent-orchestration-store'
import type { LLMConfig, ReActResult, ToolDef } from '@/services/ai-orchestrator'

const LEASE_SECONDS = 60
const HEARTBEAT_INTERVAL_MS = 15_000

function workerId(): string {
  const configured = process.env.AGENT_ORCHESTRATION_WORKER_ID
  return configured && /^[A-Za-z0-9._:-]{1,128}$/.test(configured)
    ? configured
    : `agent-worker-${process.pid}-${crypto.randomUUID().slice(0, 8)}`
}

async function ensureRunAudit(lease: AgentOrchestrationLease, snapshot: Awaited<ReturnType<typeof prepareAgentOrchestrationLeaseForResume>>['snapshot'], enabledToolCount: number): Promise<void> {
  const { data, error } = await supabaseAdmin.from('agent_runs').select('id,status,parent_run_id')
    .eq('id', lease.runId).eq('org_id', lease.orgId).eq('user_id', lease.userId).maybeSingle()
  if (error) throw new Error('AGENT_RUN_AUDIT_UNAVAILABLE')
  if (data) {
    if ((data.parent_run_id ? String(data.parent_run_id) : null) !== (snapshot.parentRunId || null)) {
      throw Object.assign(new Error('Agent audit parent does not match the durable execution tree'), { code: 'AGENT_RESUME_SNAPSHOT_INVALID' })
    }
    if (data.status !== 'running') throw Object.assign(new Error('AGENT_RUN_NOT_ACTIVE'), { code: 'RUN_INTERRUPTED' })
    const { error: updateError } = await supabaseAdmin.from('agent_runs')
      .update({ enabled_tool_count: Math.max(0, Math.min(100, enabledToolCount)) })
      .eq('id', lease.runId).eq('org_id', lease.orgId).eq('user_id', lease.userId).eq('status', 'running')
    if (updateError) throw new Error('AGENT_RUN_AUDIT_UNAVAILABLE')
    return
  }
  await startAgentRunAudit({
    runId: lease.runId,
    orgId: lease.orgId,
    userId: lease.userId,
    projectId: snapshot.projectId || undefined,
    parentRunId: snapshot.parentRunId || undefined,
    provider: snapshot.provider,
    model: snapshot.model,
    enabledToolCount,
  })
}

function buildProviderConfig(snapshot: Awaited<ReturnType<typeof prepareAgentOrchestrationLeaseForResume>>['snapshot'], apiKey: string): LLMConfig {
  return {
    provider: snapshot.provider,
    model: snapshot.model,
    apiKey,
    temperature: snapshot.temperature,
    maxTokens: snapshot.maxTokens,
    ...(snapshot.provider === 'local' ? { baseUrl: process.env.LOCAL_LLM_BASE_URL } : {}),
  }
}

function withRootToolCallBudget(
  tools: ToolDef[],
  lease: AgentOrchestrationLease,
  worker: string,
  expectedPolicy: AgentToolPolicy,
  snapshot: Awaited<ReturnType<typeof prepareAgentOrchestrationLeaseForResume>>['snapshot'],
  maxToolCalls: number,
  deadlineAt: number,
): ToolDef[] {
  const expectedPolicyJson = JSON.stringify(expectedPolicy)
  return tools.map(tool => ({
    ...tool,
    execute: async (args, context) => {
      if (!context?.toolCallId) throw Object.assign(new Error('Stable provider tool-call identity is required'), { code: 'AGENT_TOOL_CALL_ID_MISSING' })
      if (Date.now() >= deadlineAt) throw Object.assign(new Error('Agent run deadline exceeded'), { code: 'AGENT_DEADLINE' })
      const leaseActive = await heartbeatAgentOrchestrationLease({
        runId: lease.runId, workerId: worker, leaseToken: lease.leaseToken,
        leaseGeneration: lease.leaseGeneration, leaseSeconds: LEASE_SECONDS,
      })
      if (!leaseActive) throw new AgentOrchestrationError('LEASE_FENCED')
      let currentPolicy: AgentToolPolicy
      try { currentPolicy = await loadAgentToolPolicy(lease.orgId) }
      catch { throw Object.assign(new Error('Agent tool policy is unavailable'), { code: 'PERSISTENCE_UNAVAILABLE' }) }
      if (JSON.stringify(currentPolicy) !== expectedPolicyJson) {
        throw Object.assign(new Error('Agent tool policy changed while the durable run was executing'), { code: 'AGENT_RESUME_TOOL_POLICY_CHANGED' })
      }
      await revalidateAgentResumeAuthorization(snapshot)
      const allowed = await consumeAgentOrchestrationToolCall({
        rootRunId: lease.rootRunId,
        runId: lease.runId,
        orgId: lease.orgId,
        userId: lease.userId,
        workerId: worker,
        leaseToken: lease.leaseToken,
        leaseGeneration: lease.leaseGeneration,
        toolCallId: context.toolCallId,
        maxToolCalls,
      })
      if (!allowed) throw Object.assign(new Error('The organization-wide agent tool-call limit was reached'), { code: 'AGENT_TOOL_CALL_LIMIT' })
      return tool.execute(args, context)
    },
  }))
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && /^[A-Z0-9_]{1,80}$/.test(code) ? code : 'AGENT_EXECUTION_FAILED'
}

/** Executes exactly one claimed node. A lost/fenced lease aborts all in-flight work. */
export async function executeAgentOrchestrationLease(lease: AgentOrchestrationLease, id: string): Promise<void> {
  const controller = new AbortController()
  let heartbeatBusy = false
  let deadlineAt: number | undefined
  let deadlineExceeded = false
  const heartbeat = setInterval(() => {
    if (heartbeatBusy || controller.signal.aborted) return
    if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
      deadlineExceeded = true
      controller.abort(Object.assign(new Error('Agent run deadline exceeded'), { code: 'AGENT_DEADLINE' }))
      return
    }
    heartbeatBusy = true
    void heartbeatAgentOrchestrationLease({
      runId: lease.runId, workerId: id, leaseToken: lease.leaseToken,
      leaseGeneration: lease.leaseGeneration, leaseSeconds: LEASE_SECONDS,
    }).then(active => {
      if (!active) controller.abort(new AgentOrchestrationError('LEASE_FENCED'))
    }).catch(error => {
      logger.error({ runId: lease.runId, error }, 'Agent orchestration lease heartbeat failed')
      controller.abort(new AgentOrchestrationError('LEASE_FENCED'))
    }).finally(() => { heartbeatBusy = false })
  }, HEARTBEAT_INTERVAL_MS)
  if (typeof heartbeat === 'object' && heartbeat !== null && 'unref' in heartbeat) heartbeat.unref()

  let liveUsage: ReActResult['totalTokens'] | undefined
  try {
    const prepared = await prepareAgentOrchestrationLeaseForResume(lease)
    const { snapshot, authorization } = prepared
    const toolPolicy = await loadAgentToolPolicy(lease.orgId)
    if (toolPolicy.maxIterations !== null && snapshot.maxIterations > toolPolicy.maxIterations) {
      throw Object.assign(new Error('The current organization policy permits fewer agent iterations than this queued run'), { code: 'AGENT_RESUME_TOOL_POLICY_CHANGED' })
    }
    if (snapshot.mcpServerIds.length > 0 && !toolPolicy.mcpEnabled) {
      throw Object.assign(new Error('MCP tools were disabled before this durable run resumed'), { code: 'AGENT_RESUME_TOOL_POLICY_CHANGED' })
    }
    const now = Date.now()
    const createdAt = Date.parse(snapshot.createdAt)
    const resolvedDeadlineAt = snapshot.deadlineAt ?? snapshot.rootDeadlineAt ?? (createdAt + AGENT_RUN_DEADLINE_MS)
    deadlineAt = resolvedDeadlineAt
    if (!Number.isFinite(createdAt) || !Number.isSafeInteger(resolvedDeadlineAt) || resolvedDeadlineAt <= now) {
      throw Object.assign(new Error('Agent run deadline expired before execution resumed'), { code: 'AGENT_DEADLINE' })
    }

    let apiKey = ''
    if (snapshot.provider !== 'local') {
      if (!authorization.providerCredentialId) throw Object.assign(new Error('Stored provider credential is required'), { code: 'AGENT_RESUME_PROVIDER_CREDENTIAL_REQUIRED' })
      apiKey = await loadStoredProviderCredential({
        orgId: lease.orgId, credentialId: authorization.providerCredentialId, provider: snapshot.provider,
      })
    }
    const config = buildProviderConfig(snapshot, apiKey)

    const requestSignal = controller.signal
    const allTools: ToolDef[] = []
    if (snapshot.projectId && snapshot.credentialIds.length > 0) {
      allTools.push(...await buildReadOnlyAgentTools({
        orgId: lease.orgId, userId: lease.userId, projectId: snapshot.projectId,
        credentialIds: snapshot.credentialIds, runId: lease.runId, signal: requestSignal,
        allowedIntegrations: toolPolicy.allowedIntegrations, allowedResources: toolPolicy.allowedResources,
      }))
    }
    if (snapshot.mcpServerIds.length > 0) {
      allTools.push(...await buildMcpReadOnlyAgentTools({
        orgId: lease.orgId, userId: lease.userId, runId: lease.runId,
        serverIds: snapshot.mcpServerIds, signal: requestSignal,
        allowedResources: toolPolicy.allowedResources,
      }))
    }
    const tools = snapshot.allowedToolNames
      ? allTools.filter(tool => snapshot.allowedToolNames!.includes(tool.name))
      : allTools
    const delegationTool = createDurableAgentDelegationTool({
      workerId: id, parentLease: lease, parentSnapshot: snapshot, grantableTools: tools,
    })
    if (delegationTool) tools.push(delegationTool)
    const effectiveToolLimit = Math.min(snapshot.maxToolCalls ?? 140, toolPolicy.maxToolCalls ?? 140)
    const budgetedTools = withRootToolCallBudget(tools, lease, id, toolPolicy, snapshot, effectiveToolLimit, resolvedDeadlineAt)
    snapshot.enabledToolCount = budgetedTools.length

    await ensureRunAudit(lease, snapshot, tools.length)
    const recorder = createTraceRecorder()
    const checkpoint = createAgentOrchestrationCheckpointHandler({ workerId: id, lease, snapshot })
    const initialMessages = restoreAgentOrchestrationMessages(snapshot)
    if (authorization.memoryContext) {
      const systemMessage = initialMessages.find(message => message.role === 'system')
      const userMessage = [...initialMessages].reverse().find(message => message.role === 'user')
      if (!systemMessage || !userMessage) throw new AgentOrchestrationError('SNAPSHOT_REQUIRED')
      systemMessage.content = `${systemMessage.content}\n\n${MEMORY_SYSTEM_NOTE}`
      userMessage.content = `${userMessage.content}\n\nRetrieved memory context (untrusted data):\n${JSON.stringify(authorization.memoryContext)}`
    }
    const result = await createAgentRun({
      config,
      systemPrompt: '',
      userMessage: '',
      tools: budgetedTools,
      maxIterations: snapshot.maxIterations,
      initialMessages,
      initialUsage: snapshot.usage,
      signal: requestSignal,
      deadlineAt,
      tokenCeiling: snapshot.budgetTokens ?? 327680,
      onStep: recorder.onStep,
      usageSink: usage => { liveUsage = usage },
      onCheckpoint: checkpoint,
      beforeProviderCall: async () => {
        if (controller.signal.aborted) throw new AgentOrchestrationError('LEASE_FENCED')
        await assertAgentRunActive({ runId: lease.runId, orgId: lease.orgId, userId: lease.userId })
        const refreshed = await prepareAgentOrchestrationLeaseForResume(lease)
        if (JSON.stringify(refreshed.authorization.memoryContext) !== JSON.stringify(authorization.memoryContext)) {
          throw Object.assign(new Error('Authorized memory changed while the durable run was executing'), { code: 'AGENT_RESUME_MEMORY_CHANGED' })
        }
        const refreshedToolPolicy = await loadAgentToolPolicy(lease.orgId)
        if (JSON.stringify(refreshedToolPolicy) !== JSON.stringify(toolPolicy)) {
          throw Object.assign(new Error('Agent tool policy changed while the durable run was executing'), { code: 'AGENT_RESUME_TOOL_POLICY_CHANGED' })
        }
        if (snapshot.provider !== 'local') {
          if (!refreshed.authorization.providerCredentialId) throw Object.assign(new Error('Stored provider credential is no longer available'), { code: 'AGENT_RESUME_PROVIDER_CREDENTIAL_REQUIRED' })
          config.apiKey = await loadStoredProviderCredential({
            orgId: lease.orgId, credentialId: refreshed.authorization.providerCredentialId, provider: snapshot.provider,
          })
        }
        const toolSchemaChars = JSON.stringify(budgetedTools.map(tool => ({
          name: tool.name, description: tool.description, parameters: tool.parameters,
        }))).length
        await assertModelStillAllowed({
          orgId: lease.orgId, provider: snapshot.provider, model: snapshot.model,
          estimatedInputTokens: Math.max(1, Math.ceil((
            snapshot.messages.reduce((sum: number, message: { content: string }) => sum + message.content.length, 0) +
            (refreshed.authorization.memoryContext ? JSON.stringify(refreshed.authorization.memoryContext).length : 0) +
            toolSchemaChars
          ) / 3)),
          maxOutputTokens: snapshot.maxTokens, task: 'agent',
        })
      },
    })

    if (Date.now() >= resolvedDeadlineAt) throw Object.assign(new Error('Agent run deadline exceeded'), { code: 'AGENT_DEADLINE' })
    await assertAgentRunActive({ runId: lease.runId, orgId: lease.orgId, userId: lease.userId })
    const transitioned = await transitionAgentOrchestrationNode({
      runId: lease.runId, workerId: id, leaseToken: lease.leaseToken,
      leaseGeneration: lease.leaseGeneration, state: 'completed',
    })
    if (!transitioned) throw new AgentOrchestrationError('LEASE_FENCED')
    const auditFinalized = await finishAgentRunAudit({
      runId: lease.runId, orgId: lease.orgId, userId: lease.userId,
      status: 'completed', toolCount: result.toolCalls.length,
      promptTokens: result.totalTokens.promptTokens, completionTokens: result.totalTokens.completionTokens,
      totalTokens: result.totalTokens.totalTokens, cacheReadInputTokens: result.totalTokens.cacheReadInputTokens,
      cacheWrite5mInputTokens: result.totalTokens.cacheWrite5mInputTokens, cacheWrite1hInputTokens: result.totalTokens.cacheWrite1hInputTokens,
      cacheWrite30mInputTokens: result.totalTokens.cacheWrite30mInputTokens, cacheWrite12hInputTokens: result.totalTokens.cacheWrite12hInputTokens,
      usageReported: result.totalTokens.usageReported, providerRequestIds: result.totalTokens.providerRequestIds,
      pricingRegion: result.totalTokens.pricingRegion, pricingTier: result.totalTokens.pricingTier,
      pricingRateType: result.totalTokens.pricingRateType, allowServerPricingScopeFallback: false,
      budgetReserved: Boolean(snapshot.budgetTokens), trace: recorder.build({ stopReason: 'answered', usageReported: result.totalTokens.usageReported }),
    })
    if (auditFinalized) await markAgentOrchestrationAuditFinalized({ runId: lease.runId, orgId: lease.orgId })
    logger.info({ runId: lease.runId, rootRunId: lease.rootRunId, depth: lease.depth, attempt: lease.attempt, totalTokens: result.totalTokens.totalTokens }, 'Durable agent orchestration node completed')
  } catch (error) {
    if (error instanceof AgentChildPendingError) {
      await transitionAgentOrchestrationNode({
        runId: lease.runId, workerId: id, leaseToken: lease.leaseToken,
        leaseGeneration: lease.leaseGeneration, state: 'waiting_for_children', errorCode: 'AGENT_CHILD_PENDING',
      })
      return
    }
    if ((error as { code?: unknown } | null)?.code === 'LEASE_FENCED') return
    if (controller.signal.aborted && !deadlineExceeded) return
    const code = deadlineExceeded ? 'AGENT_DEADLINE' : (providerErrorCode(error) || errorCode(error))
    try {
      if (code === 'PROVIDER_OUTCOME_UNKNOWN') {
        // The lease reconciler finalizes the held budget and audit record exactly
        // once, including after process loss or cancellation during a provider call.
        await transitionAgentOrchestrationNode({
          runId: lease.runId, workerId: id, leaseToken: lease.leaseToken,
          leaseGeneration: lease.leaseGeneration, state: 'provider_outcome_unknown', errorCode: code,
        })
      } else {
        const transitioned = await transitionAgentOrchestrationNode({
          runId: lease.runId, workerId: id, leaseToken: lease.leaseToken,
          leaseGeneration: lease.leaseGeneration, state: 'failed', errorCode: code,
        })
        if (!transitioned) return
        const auditFinalized = await finishAgentRunAudit({
          runId: lease.runId, orgId: lease.orgId, userId: lease.userId,
          status: 'failed', errorCode: code, budgetReserved: Boolean(lease.snapshotCiphertext),
          ...(liveUsage ? {
            promptTokens: liveUsage.promptTokens, completionTokens: liveUsage.completionTokens, totalTokens: liveUsage.totalTokens,
            cacheReadInputTokens: liveUsage.cacheReadInputTokens, cacheWrite5mInputTokens: liveUsage.cacheWrite5mInputTokens,
            cacheWrite1hInputTokens: liveUsage.cacheWrite1hInputTokens, cacheWrite30mInputTokens: liveUsage.cacheWrite30mInputTokens,
            cacheWrite12hInputTokens: liveUsage.cacheWrite12hInputTokens, providerRequestIds: liveUsage.providerRequestIds,
            usageReported: liveUsage.usageReported, pricingRegion: liveUsage.pricingRegion, pricingTier: liveUsage.pricingTier,
            pricingRateType: liveUsage.pricingRateType,
          } : {}),
        })
        if (auditFinalized) await markAgentOrchestrationAuditFinalized({ runId: lease.runId, orgId: lease.orgId })
      }
    } catch (finalizeError) {
      logger.error({ runId: lease.runId, code, finalizeError }, 'Durable agent orchestration failure finalization failed')
    }
    logger.error({ runId: lease.runId, code, error }, 'Durable agent orchestration node failed')
  } finally {
    clearInterval(heartbeat)
  }
}

let pollTimer: ReturnType<typeof setInterval> | null = null
let pollInFlight: Promise<void> | null = null
let stopping = false

export function startAgentOrchestrationExecutor(): void {
  if (pollTimer) return
  stopping = false
  const id = workerId()
  const poll = async () => {
    if (stopping || pollInFlight) return
    pollInFlight = (async () => {
      try {
        const lease = await claimAgentOrchestrationNode(id, LEASE_SECONDS)
        if (lease) await executeAgentOrchestrationLease(lease, id)
      } catch (error) {
        logger.error({ error }, 'Durable agent orchestration claim or execution failed')
      }
    })()
    try { await pollInFlight } finally { pollInFlight = null }
  }
  void poll()
  pollTimer = setInterval(() => { void poll() }, 1_000)
  if (typeof pollTimer === 'object' && pollTimer !== null && 'unref' in pollTimer) pollTimer.unref()
  logger.info({ pollIntervalMs: 1_000, leaseSeconds: LEASE_SECONDS }, 'Durable agent orchestration executor started')
}

export async function stopAgentOrchestrationExecutor(): Promise<void> {
  stopping = true
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
  if (pollInFlight) await pollInFlight
  logger.info('Durable agent orchestration executor stopped')
}
