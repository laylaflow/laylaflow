import crypto from 'node:crypto'
import logger from '@/lib/logger'
import { supabaseAdmin } from '@/lib/db'
import { createAgentRun } from '@/services/agent-service'
import { buildReadOnlyAgentTools } from '@/services/agent-tool-broker'
import { buildMcpReadOnlyAgentTools } from '@/services/agent-mcp-tools'
import { loadAgentToolPolicy } from '@/services/agent-tool-policy'
import { loadStoredProviderCredential } from '@/services/ai-fallback-credentials'
import { assertAgentRunActive, finishAgentRunAudit, startAgentRunAudit } from '@/services/agent-run-audit'
import { assertModelStillAllowed } from '@/services/ai-model-gate'
import { providerErrorCode } from '@/services/llm-provider-error'
import { markAiRunProviderOutcomeUnknown } from '@/services/ai-budget'
import { createTraceRecorder, stopReasonFor } from '@/services/agent-run-trace'
import { AGENT_RUN_DEADLINE_MS } from '@/services/agent-run-limits'
import { AgentChildPendingError, createDurableAgentDelegationTool } from '@/services/agent-orchestration-delegation'
import {
  AgentOrchestrationError,
  claimAgentOrchestrationNode,
  createAgentOrchestrationCheckpointHandler,
  prepareAgentOrchestrationLeaseForResume,
  restoreAgentOrchestrationMessages,
  transitionAgentOrchestrationNode,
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
  const { data, error } = await supabaseAdmin.from('agent_runs').select('id,status')
    .eq('id', lease.runId).eq('org_id', lease.orgId).eq('user_id', lease.userId).maybeSingle()
  if (error) throw new Error('AGENT_RUN_AUDIT_UNAVAILABLE')
  if (data) {
    if (data.status !== 'running') throw Object.assign(new Error('AGENT_RUN_NOT_ACTIVE'), { code: 'RUN_INTERRUPTED' })
    return
  }
  await startAgentRunAudit({
    runId: lease.runId,
    orgId: lease.orgId,
    userId: lease.userId,
    projectId: snapshot.projectId || undefined,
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

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && /^[A-Z0-9_]{1,80}$/.test(code) ? code : 'AGENT_EXECUTION_FAILED'
}

async function finishFailedRun(lease: AgentOrchestrationLease, error: unknown, usage?: ReActResult['totalTokens']): Promise<void> {
  const code = errorCode(error)
  if (code === 'LEASE_FENCED' || code === 'RUN_INTERRUPTED') return
  if (code === 'PROVIDER_OUTCOME_UNKNOWN') {
    await markAiRunProviderOutcomeUnknown(lease.orgId, lease.runId)
    await finishAgentRunAudit({
      runId: lease.runId, orgId: lease.orgId, userId: lease.userId,
      status: 'failed', errorCode: code, budgetReserved: false,
      ...(usage ? {
        promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, totalTokens: usage.totalTokens,
        providerRequestIds: usage.providerRequestIds, usageReported: usage.usageReported,
      } : {}),
    })
    await transitionAgentOrchestrationNode({
      runId: lease.runId, workerId: leaseWorkerId, leaseToken: lease.leaseToken,
      leaseGeneration: lease.leaseGeneration, state: 'provider_outcome_unknown', errorCode: code,
    })
    return
  }
  await finishAgentRunAudit({
    runId: lease.runId, orgId: lease.orgId, userId: lease.userId,
    status: 'failed', errorCode: code, budgetReserved: Boolean(lease.snapshotCiphertext),
    ...(usage ? {
      promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, totalTokens: usage.totalTokens,
      cacheReadInputTokens: usage.cacheReadInputTokens, cacheWrite5mInputTokens: usage.cacheWrite5mInputTokens,
      cacheWrite1hInputTokens: usage.cacheWrite1hInputTokens, cacheWrite30mInputTokens: usage.cacheWrite30mInputTokens,
      cacheWrite12hInputTokens: usage.cacheWrite12hInputTokens, providerRequestIds: usage.providerRequestIds,
      usageReported: usage.usageReported, pricingRegion: usage.pricingRegion, pricingTier: usage.pricingTier,
      pricingRateType: usage.pricingRateType,
    } : {}),
  })
  await transitionAgentOrchestrationNode({
    runId: lease.runId, workerId: leaseWorkerId, leaseToken: lease.leaseToken,
    leaseGeneration: lease.leaseGeneration, state: 'failed', errorCode: code,
  })
}

let leaseWorkerId = ''

/** Executes exactly one claimed node. A lost/fenced lease aborts all in-flight work. */
export async function executeAgentOrchestrationLease(lease: AgentOrchestrationLease, id: string): Promise<void> {
  leaseWorkerId = id
  const controller = new AbortController()
  let heartbeatBusy = false
  const heartbeat = setInterval(() => {
    if (heartbeatBusy || controller.signal.aborted) return
    heartbeatBusy = true
    void import('@/services/agent-orchestration-store').then(({ heartbeatAgentOrchestrationLease }) =>
      heartbeatAgentOrchestrationLease({
        runId: lease.runId, workerId: id, leaseToken: lease.leaseToken,
        leaseGeneration: lease.leaseGeneration, leaseSeconds: LEASE_SECONDS,
      }),
    ).then(active => {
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
    const now = Date.now()
    const createdAt = Date.parse(snapshot.createdAt)
    const deadlineAt = createdAt + AGENT_RUN_DEADLINE_MS
    if (!Number.isFinite(createdAt) || deadlineAt <= now) {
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

    await ensureRunAudit(lease, snapshot, tools.length)
    const recorder = createTraceRecorder()
    const checkpoint = createAgentOrchestrationCheckpointHandler({ workerId: id, lease, snapshot })
    const result = await createAgentRun({
      config,
      systemPrompt: '',
      userMessage: '',
      tools,
      maxIterations: snapshot.maxIterations,
      initialMessages: restoreAgentOrchestrationMessages(snapshot),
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
        await prepareAgentOrchestrationLeaseForResume(lease)
        await assertModelStillAllowed({
          orgId: lease.orgId, provider: snapshot.provider, model: snapshot.model,
          estimatedInputTokens: Math.max(1, Math.ceil(snapshot.messages.reduce((sum, message) => sum + message.content.length, 0) / 3)),
          maxOutputTokens: snapshot.maxTokens, task: 'agent',
        })
      },
    })

    const transitioned = await transitionAgentOrchestrationNode({
      runId: lease.runId, workerId: id, leaseToken: lease.leaseToken,
      leaseGeneration: lease.leaseGeneration, state: 'completed',
    })
    if (!transitioned) throw new AgentOrchestrationError('LEASE_FENCED')
    await finishAgentRunAudit({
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
    logger.info({ runId: lease.runId, rootRunId: lease.rootRunId, depth: lease.depth, attempt: lease.attempt, totalTokens: result.totalTokens.totalTokens }, 'Durable agent orchestration node completed')
  } catch (error) {
    if (error instanceof AgentChildPendingError) {
      await transitionAgentOrchestrationNode({
        runId: lease.runId, workerId: id, leaseToken: lease.leaseToken,
        leaseGeneration: lease.leaseGeneration, state: 'waiting_for_children', errorCode: 'AGENT_CHILD_PENDING',
      })
      return
    }
    if ((error as { code?: unknown } | null)?.code === 'LEASE_FENCED' || controller.signal.aborted) return
    const code = providerErrorCode(error) || errorCode(error)
    try {
      if (code === 'PROVIDER_OUTCOME_UNKNOWN') {
        await markAiRunProviderOutcomeUnknown(lease.orgId, lease.runId)
        await transitionAgentOrchestrationNode({
          runId: lease.runId, workerId: id, leaseToken: lease.leaseToken,
          leaseGeneration: lease.leaseGeneration, state: 'provider_outcome_unknown', errorCode: code,
        })
        await finishAgentRunAudit({
          runId: lease.runId, orgId: lease.orgId, userId: lease.userId,
          status: 'failed', errorCode: code, budgetReserved: false,
          ...(liveUsage ? { promptTokens: liveUsage.promptTokens, completionTokens: liveUsage.completionTokens, totalTokens: liveUsage.totalTokens, providerRequestIds: liveUsage.providerRequestIds, usageReported: liveUsage.usageReported } : {}),
        })
      } else {
        await transitionAgentOrchestrationNode({
          runId: lease.runId, workerId: id, leaseToken: lease.leaseToken,
          leaseGeneration: lease.leaseGeneration, state: 'failed', errorCode: code,
        })
        await finishAgentRunAudit({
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
