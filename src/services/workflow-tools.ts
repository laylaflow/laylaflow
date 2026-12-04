import crypto from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import { sanitizeErrorMessage } from '@/lib/redaction'
import { readToolBindings, TOOL_MAX_ITERATIONS } from '@/lib/sub-nodes'
import { createAgentRun } from './agent-service'
import { AgentToolBrokerError, buildAgentActionProposalTools, buildReadOnlyAgentTools } from './agent-tool-broker'
import { AgentToolPolicyUnavailableError, limitToolCalls, loadAgentToolPolicy } from './agent-tool-policy'
import { agentRunProvider, finishAgentRunAudit, startAgentRunAudit } from './agent-run-audit'
import { AGENT_RUN_DEADLINE_MS } from './agent-run-limits'
import { loadAgentSettings } from './agent-settings'
import { createTraceRecorder, stopReasonFor } from './agent-run-trace'
import { AiModelPolicyRefusedError, assertModelStillAllowed } from './ai-model-gate'
import type { LLMConfig, ReActResult } from './ai-orchestrator'

/**
 * The tool loop of a workflow AI step that has Tool sub-nodes plugged in (src/lib/sub-nodes.ts).
 *
 * It reuses the agent's governed pieces and adds nothing new to trust:
 *  - the tools are the broker's reviewed READ operations; a write is only ever an approval PROPOSAL that a second
 *    person must approve, and only if the Tool allows it and the organization's tool policy allows proposals;
 *  - the organization tool policy applies: allowed integrations, resource limits, the shared call cap, the iteration cap;
 *  - the tools act as a person: whoever last saved this workflow, and only while that person is still an active owner
 *    or admin, the same bar as lending credentials to an agent. A workflow saved by someone else later stops using
 *    tools rather than borrowing the earlier person's access;
 *  - the model policy is re-read before each model request after the first, and the run stops at its token ceiling;
 *  - a durable, secret-free run record and decision trail are written, like an agent run.
 * Nothing is run when any check fails, and a failed run is never retried (a retry could repeat a proposal).
 */
export type WorkflowToolsFailure = {
  ok: false
  code: string
  message: string
  retryable: boolean
  /** Provider request ids of requests that already reached the provider, for invoice matching. */
  usage?: ReActResult['totalTokens']
}
export type WorkflowToolsResult =
  | { ok: true; answer: string; usage: ReActResult['totalTokens']; runId: string; actions: Array<{ tool: string; ok: boolean }>; proposals: number; iterations: number }
  | WorkflowToolsFailure

export interface WorkflowToolsInput {
  orgId?: string
  projectId?: string
  executionId?: string
  /** `toolBindings` from the folded step (anything unexpected is dropped). */
  bindings: unknown
  config: LLMConfig
  systemPrompt: string
  userMessage: string
  maxIterations: number
  context?: Record<string, unknown>
  /** Most tokens the loop may spend: the reservation the engine made for this step. */
  tokenCeiling: number
  estimatedInputTokens: number
  signal?: AbortSignal
  /** Let the agent hand sub-tasks to helper agents that borrow its read tools. Needs the organization's delegation setting. */
  delegation?: boolean
  /**
   * The person the tools act as, when the run is not a workflow execution (a Virtual Office desk). Only trusted
   * server code may set this. They must still be an active owner or admin, checked here, before any tool exists.
   */
  actorUserId?: string
}

const fail = (code: string, message: string, retryable = false, usage?: ReActResult['totalTokens']): WorkflowToolsFailure => ({ ok: false, code, message, retryable, ...(usage ? { usage } : {}) })

/** The person the tools act as, or a refusal. Nothing has run yet, so a database outage is retryable. */
export async function resolveToolActor(orgId: string, projectId: string, executionId: string): Promise<{ ok: true; userId: string } | WorkflowToolsFailure> {
  try {
    const { data: execution, error: executionError } = await supabaseAdmin.from(TABLES.executions).select('workflow_id').eq('id', executionId).maybeSingle()
    if (executionError) throw executionError
    const workflowId = execution ? String((execution as Record<string, unknown>).workflow_id || '') : ''
    if (!workflowId) return fail('TOOLS_ACTOR_REQUIRED', 'This run is not linked to a workflow, so tools cannot be used')
    const { data: workflow, error: workflowError } = await supabaseAdmin.from(TABLES.workflows).select('id,version').eq('id', workflowId).eq('project_id', projectId).maybeSingle()
    if (workflowError) throw workflowError
    if (!workflow) return fail('TOOLS_ACTOR_REQUIRED', 'The workflow is not in this project, so tools cannot be used')
    const { data: saved, error: savedError } = await supabaseAdmin.from(TABLES.workflow_versions).select('created_by').eq('workflow_id', workflowId).eq('version', (workflow as Record<string, unknown>).version).maybeSingle()
    if (savedError) throw savedError
    const userId = saved ? String((saved as Record<string, unknown>).created_by || '') : ''
    if (!userId) return fail('TOOLS_ACTOR_REQUIRED', 'Tools act as the person who last saved this workflow, and that person is not recorded. Save the workflow again as an owner or admin.')
    const { data: member, error: memberError } = await supabaseAdmin.from(TABLES.organization_members).select('user_id').eq('org_id', orgId).eq('user_id', userId).eq('status', 'active').in('role', ['owner', 'admin']).maybeSingle()
    if (memberError) throw memberError
    if (!member) return fail('TOOLS_ACTOR_NOT_ADMIN', 'Tools use your connected apps, so the person who last saved this workflow must be an owner or admin of the organization. Ask an owner or admin to save it again.')
    return { ok: true, userId }
  } catch (error) {
    logger.error({ orgId, executionId, error }, 'Workflow tool actor lookup failed')
    return fail('TOOLS_UNAVAILABLE', 'Tools are temporarily unavailable', true)
  }
}

/** A named person acts only while they are an active owner or admin of the organization. */
export async function confirmToolActor(orgId: string, userId: string): Promise<{ ok: true; userId: string } | WorkflowToolsFailure> {
  try {
    const { data: member, error } = await supabaseAdmin.from(TABLES.organization_members).select('user_id').eq('org_id', orgId).eq('user_id', userId).eq('status', 'active').in('role', ['owner', 'admin']).maybeSingle()
    if (error) throw error
    if (!member) return fail('TOOLS_ACTOR_NOT_ADMIN', 'This employee uses connected apps as the person who gave it access, and that person is no longer an active owner or admin. An owner or admin must save its app access again.')
    return { ok: true, userId }
  } catch (error) {
    logger.error({ orgId, error }, 'Workflow tool actor check failed')
    return fail('TOOLS_UNAVAILABLE', 'Tools are temporarily unavailable', true)
  }
}

function auditErrorCode(error: unknown): string {
  if (error instanceof AiModelPolicyRefusedError) return error.code
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
  if (code === 'AGENT_CANCELLED' || code === 'AGENT_DEADLINE') return code
  if (error instanceof Error && (error.message.includes('maximum') || error.message.includes('tool call limit'))) return 'EXECUTION_LIMIT_REACHED'
  return 'AGENT_EXECUTION_FAILED'
}

export async function runWorkflowToolLoop(input: WorkflowToolsInput): Promise<WorkflowToolsResult> {
  const { orgId, projectId, executionId } = input
  if (!orgId || !projectId || !executionId) return fail('TOOLS_CONTEXT_REQUIRED', 'Tools need organization, project and run context')
  const bindings = readToolBindings(input.bindings)
  if (bindings.length === 0) return fail('TOOLS_NOT_CONFIGURED', 'Choose a credential on each Tool node')
  if (input.config.provider !== 'openai' && input.config.provider !== 'anthropic') return fail('TOOLS_PROVIDER_UNSUPPORTED', 'Tools work with OpenAI and Anthropic models. Pick one of those in the Chat Model.')

  const actor = input.actorUserId ? await confirmToolActor(orgId, input.actorUserId) : await resolveToolActor(orgId, projectId, executionId)
  if (!actor.ok) return actor

  let policy: Awaited<ReturnType<typeof loadAgentToolPolicy>>
  try {
    policy = await loadAgentToolPolicy(orgId)
  } catch (error) {
    if (error instanceof AgentToolPolicyUnavailableError) return fail('TOOLS_UNAVAILABLE', 'Agent tool policy is temporarily unavailable', true)
    return fail('TOOLS_UNAVAILABLE', 'Unable to evaluate the agent tool policy', true)
  }

  const runId = crypto.randomUUID()
  let tools: Awaited<ReturnType<typeof buildReadOnlyAgentTools>> = []
  try {
    const common = { orgId, userId: actor.userId, projectId, runId, allowedIntegrations: policy.allowedIntegrations, allowedResources: policy.allowedResources }
    const readTools = await buildReadOnlyAgentTools({ ...common, credentialIds: bindings.map(binding => binding.credentialId), signal: input.signal })
    const proposalIds = policy.proposalsEnabled ? bindings.filter(binding => binding.proposals).map(binding => binding.credentialId) : []
    const proposalTools = proposalIds.length > 0 ? await buildAgentActionProposalTools({ ...common, credentialIds: proposalIds }) : []
    tools = [...readTools, ...proposalTools]
    if (tools.length === 0) throw new AgentToolBrokerError('The selected credentials do not expose supported read tools.', 'NO_SUPPORTED_TOOLS')
  } catch (error) {
    if (error instanceof AgentToolBrokerError) {
      if (error.code === 'POLICY_DENIED') return fail('AGENT_POLICY_INTEGRATION_DENIED', error.message)
      if (error.code === 'DATABASE_UNAVAILABLE') return fail('TOOLS_UNAVAILABLE', 'Tools are temporarily unavailable', true)
      return fail(error.code === 'INVALID_SCOPE' || error.code === 'CREDENTIALS_UNAVAILABLE' ? 'TOOLS_SCOPE_INVALID' : 'TOOLS_NOT_CONFIGURED', error.message)
    }
    logger.error({ orgId, runId, error }, 'Failed to initialize workflow tools')
    return fail('TOOLS_UNAVAILABLE', 'Unable to initialize the selected tools', true)
  }
  const limited = limitToolCalls(tools, policy.maxToolCalls)
  tools = limited.tools
  if (input.delegation === true) {
    // Helper agents are an organization-level opt-in, the same switch the agent playground and Virtual Office use.
    let delegationEnabled = false
    try { delegationEnabled = (await loadAgentSettings(orgId)).delegationEnabled } catch { return fail('TOOLS_UNAVAILABLE', 'Helper agent settings are temporarily unavailable', true) }
    if (!delegationEnabled) return fail('DELEGATION_DISABLED', 'Helper agents are turned off for this organization. An owner or admin can turn them on under Settings, Agent memory.')
  }
  const proposalToolNames = new Set(tools.filter(tool => tool.name.startsWith('propose_action_')).map(tool => tool.name))
  const deadlineAt = Date.now() + AGENT_RUN_DEADLINE_MS
  if (input.delegation === true) {
    // Helpers are lent read tools only: never the proposal tools, and never delegation itself beyond the governed depth limits.
    // Loaded only when helpers are on: the module reaches the web framework, which ordinary workflow runs never need.
    let buildRunDelegationTool: typeof import('./agent-run-extensions').buildRunDelegationTool
    try { ({ buildRunDelegationTool } = await import('./agent-run-extensions')) } catch (error) {
      logger.error({ orgId, runId, error }, 'Helper agent module could not be loaded')
      return fail('TOOLS_UNAVAILABLE', 'Helper agents are temporarily unavailable', true)
    }
    const delegationTool = buildRunDelegationTool({
      orgId, runId, config: input.config, readTools: tools.filter(tool => !tool.name.startsWith('propose_action_')),
      signal: input.signal, deadlineAt,
      beforeModelCall: record => assertModelStillAllowed({ orgId, provider: input.config.provider, model: record.model || input.config.model, estimatedInputTokens: input.estimatedInputTokens, maxOutputTokens: input.config.maxTokens ?? 2048, task: 'agent' }),
    })
    if (delegationTool) tools = [...tools, delegationTool]
  }
  const iterations = Math.max(1, Math.min(input.maxIterations, TOOL_MAX_ITERATIONS, policy.maxIterations ?? TOOL_MAX_ITERATIONS))

  const recorder = createTraceRecorder()
  let live: ReActResult['totalTokens'] | undefined
  try {
    await startAgentRunAudit({ runId, orgId, userId: actor.userId, projectId, provider: input.config.provider, model: input.config.model, enabledToolCount: tools.length })
  } catch {
    return fail('TOOLS_UNAVAILABLE', 'Tools are temporarily unavailable', true)
  }
  try {
    const result = await createAgentRun({
      config: input.config,
      systemPrompt: input.systemPrompt,
      userMessage: input.userMessage,
      tools,
      maxIterations: iterations,
      context: input.context,
      tokenCeiling: input.tokenCeiling + 256,
      signal: input.signal,
      deadlineAt,
      onStep: recorder.onStep,
      usageSink: usage => { live = usage },
      beforeProviderCall: () => assertModelStillAllowed({ orgId, provider: input.config.provider, model: input.config.model, estimatedInputTokens: input.estimatedInputTokens, maxOutputTokens: input.config.maxTokens ?? 2048, task: 'agent' }),
    })
    const actions = result.iterations.flatMap(iteration => {
      if (!iteration.action) return []
      const separator = iteration.action.indexOf('(')
      const tool = separator < 0 ? iteration.action : iteration.action.slice(0, separator)
      return [{ tool, ok: !/^error/i.test(iteration.observation || '') }]
    })
    const usage = result.totalTokens
    try {
      await finishAgentRunAudit({
        runId, orgId, userId: actor.userId, status: 'completed', toolCount: actions.length,
        promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, totalTokens: usage.totalTokens,
        cacheReadInputTokens: usage.cacheReadInputTokens, cacheWrite5mInputTokens: usage.cacheWrite5mInputTokens, cacheWrite1hInputTokens: usage.cacheWrite1hInputTokens, cacheWrite30mInputTokens: usage.cacheWrite30mInputTokens, cacheWrite12hInputTokens: usage.cacheWrite12hInputTokens,
        usageReported: usage.usageReported, providerRequestIds: usage.providerRequestIds, pricingRegion: usage.pricingRegion, pricingTier: usage.pricingTier, pricingRateType: usage.pricingRateType,
        allowServerPricingScopeFallback: false,
        // The workflow engine settles this step's budget itself, so the run record must not settle it a second time.
        budgetReserved: false,
        trace: recorder.build({ stopReason: 'answered', usageReported: usage.usageReported }),
        provider: agentRunProvider(input.config.provider), model: input.config.model,
      })
    } catch (auditError) {
      logger.error({ runId, auditError }, 'Could not finalize workflow tool run audit record')
    }
    return { ok: true, answer: result.finalAnswer, usage, runId, actions, proposals: actions.filter(action => proposalToolNames.has(action.tool) && action.ok).length, iterations: result.iterations.length }
  } catch (error) {
    try {
      await finishAgentRunAudit({ runId, orgId, userId: actor.userId, status: 'failed', errorCode: auditErrorCode(error), budgetReserved: false, trace: recorder.build({ stopReason: stopReasonFor(error, false) }) })
    } catch (auditError) {
      logger.error({ runId, auditError }, 'Could not finalize failed workflow tool run audit record')
    }
    logger.warn({ orgId, runId, toolCount: tools.length, error: sanitizeErrorMessage(error instanceof Error ? error.message : 'Unknown error') }, 'Workflow tool run failed')
    const partial = live && live.providerRequestIds.length > 0 ? live : undefined
    if (error instanceof AiModelPolicyRefusedError) return fail(error.code, `${error.message} The step was stopped before its next model call.`, false, partial)
    const code = auditErrorCode(error)
    const message = code === 'AGENT_DEADLINE' ? 'The step reached its time limit' : code === 'AGENT_CANCELLED' ? 'The step was cancelled' : code === 'EXECUTION_LIMIT_REACHED' ? 'The step reached its execution limit' : 'The AI step with tools failed'
    return fail(code, message, false, partial)
  }
}
