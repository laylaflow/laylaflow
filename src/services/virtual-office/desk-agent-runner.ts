// ===== Virtual Office — run a desk agent on a real model =====
//
// Reuses the canvas AI engine (aiAgentExecutor) so model policy, keys, pricing and the
// organization's AI token budget behave exactly like a canvas AI step. The reservation
// is made here, as the canvas engine does around its own AI nodes, and settled with
// what the provider reported. Nothing is invented: any failure comes back as a message.

import { isAutomationPaused, AUTOMATION_PAUSED_CODE, AUTOMATION_PAUSED_MESSAGE } from '../org-automation-pause'
import logger from '@/lib/logger'
import { supabaseAdmin } from '@/lib/db'
import { aiAgentExecutor } from '@/services/node-executors/ai'
import { estimateWorkflowAiNodeBudget, estimateWorkflowAiNodeTokenEstimate, reserveAiRunBudget, finalizeAiRunBudget, reportedWorkflowAiUsageTokens, extractAiUsageDetails } from '@/services/ai-budget'
import { gateAiModel } from '@/services/ai-model-gate'
import { normalizeAiModelId } from '@/services/ai-models'
import { resolveDeskAiCredential, missingDeskAiKeyMessage } from './desk-ai-credential'
import { runWorkflowToolLoop } from '@/services/workflow-tools'
import { TOOL_DEFAULT_ITERATIONS } from '@/lib/sub-nodes'
import { prepareDeskTools } from './desk-tools'
import { AGENT_BUDGET_REACHED_CODE, decideAgentBudget } from './agent-limit-rules'
import { readAgentLimits, readAgentMonthSpend, recordAgentSpend } from './agent-limits'
import { readAgentPause } from './agent-outcomes'
import { AGENT_PAUSED_CODE, pausedMessage } from './agent-outcome-rules'
import { UNSUPPORTED_DESK_MODEL_CODE, unsupportedDeskModelMessage } from './desk-model-options'
import { resolveDeskModel, buildDeskSystemPrompt, buildDeskUserMessage, type DeskPromptInput } from './desk-agent-model'

export interface DeskAgentRunInput extends DeskPromptInput {
  orgId: string
  runId: string
  stepKey: string
  agentModel: string
  /** The seated employee, so its monthly limit and spend apply. Without it no limit applies. */
  agentId?: string
  /** Pipeline runs only. Chat never uses apps: it is started by any member, but the apps act as the owner who granted them. */
  useTools?: boolean
  maxTokens?: number
  signal?: AbortSignal
}

export type DeskAgentRunResult =
  | { ok: true; response: string; model: string; provider: string; tokens: number; usage: Record<string, unknown>; fallbackUsed?: boolean; toolsUsed?: Array<{ tool: string; ok: boolean }>; proposalsCreated?: number }
  | { ok: false; message: string; code: string }

export async function runDeskAgentOnModel(input: DeskAgentRunInput): Promise<DeskAgentRunResult> {
  if (await isAutomationPaused(input.orgId)) return { ok: false, code: AUTOMATION_PAUSED_CODE, message: AUTOMATION_PAUSED_MESSAGE }
  // The owner's monthly limit for this employee: run, switch to the cheaper fallback model, or stop.
  let modelName = input.agentModel
  let fallbackUsed = false
  if (input.agentId) {
    // An owner can pause an employee whose results are not good enough. A pause that cannot be read stops the desk,
    // because running when someone chose to stop is worse than a retry.
    try {
      const pause = await readAgentPause(input.orgId, input.agentId)
      if (pause) return { ok: false, code: AGENT_PAUSED_CODE, message: pausedMessage(input.agentName, pause.reason) }
    } catch (error) {
      logger.error({ orgId: input.orgId, agentId: input.agentId, error }, 'Agent pause could not be checked; stopping the desk')
      return { ok: false, code: 'AGENT_PAUSE_UNREADABLE', message: `${input.agentName} could not be checked right now, so this desk did not run. Try again.` }
    }
    try {
      const limits = await readAgentLimits(input.orgId, input.agentId)
      if (limits.monthlyBudgetMicrousd !== null) {
        const spent = await readAgentMonthSpend(input.orgId, input.agentId)
        const decision = decideAgentBudget({ agentName: input.agentName, budgetMicrousd: limits.monthlyBudgetMicrousd, spentMicrousd: spent.costMicrousd, fallbackModel: limits.fallbackModel })
        if (decision.action === 'stop') return { ok: false, code: AGENT_BUDGET_REACHED_CODE, message: decision.message }
        if (decision.action === 'fallback') { modelName = decision.model; fallbackUsed = true }
      }
    } catch (error) {
      // The organization's own AI budget still protects the account, so a limit that cannot be read does not stop the desk.
      logger.error({ orgId: input.orgId, agentId: input.agentId, error }, 'Agent limit could not be checked; running without it')
    }
  }
  const choice = resolveDeskModel(modelName)
  // An unsupported model name never runs and never reserves budget: the owner must pick a model.
  if (!choice) return { ok: false, code: UNSUPPORTED_DESK_MODEL_CODE, message: unsupportedDeskModelMessage(modelName) }
  // Apps the owner gave this employee. None means a plain answer; a problem with them stops the desk with a plain reason.
  const tools: Awaited<ReturnType<typeof prepareDeskTools>> = input.useTools ? await prepareDeskTools(input.orgId, input.agentId, modelName) : { kind: 'none' }
  if (tools.kind === 'refused') return { ok: false, code: tools.code, message: tools.message }
  const maxTokens = Math.max(256, Math.min(4096, input.maxTokens ?? 1500))
  const data: Record<string, unknown> = {
    provider: choice.provider,
    model: choice.model,
    systemPrompt: buildDeskSystemPrompt({ ...input, hasTools: tools.kind === 'ready' }),
    userMessage: buildDeskUserMessage(input),
    maxTokens,
    temperature: 0.4,
    ...(tools.kind === 'ready' ? { toolBindings: tools.bindings, maxIterations: TOOL_DEFAULT_ITERATIONS } : {}),
  }
  const context: Record<string, unknown> = { subject: input.subject, trigger: input.trigger }
  const reservationId = `office:${input.runId}:${input.stepKey}`
  const model = normalizeAiModelId(choice.provider, choice.model)
  const tokens = estimateWorkflowAiNodeBudget('ai_agent', data, context)
  const estimate = estimateWorkflowAiNodeTokenEstimate('ai_agent', data, context)

  try {
    // A desk makes one plain completion with no tool loop, so the model needs chat only. The 'agent' task also
    // demands provider tool calling, which would refuse every Gemini model for a call that never uses tools.
    const gate = await gateAiModel({ orgId: input.orgId, provider: choice.provider, model: model || 'gpt-4o-mini', estimatedInputTokens: estimate?.estimatedInputTokens ?? 327_680, maxOutputTokens: estimate?.maxOutputTokensPerCall ?? tokens, task: tools.kind === 'ready' ? 'agent' : 'workflow' })
    if (!gate.ok) return { ok: false, message: gate.message, code: gate.code }
    const reservation = await reserveAiRunBudget(input.orgId, reservationId, tokens, { operation: 'office_desk_agent', provider: choice.provider, model: model || undefined })
    if (!reservation.allowed) {
      return { ok: false, code: 'AI_BUDGET_EXCEEDED', message: reservation.message ?? `Your organization's daily AI token budget is used up (${reservation.used_tokens}/${reservation.daily_limit}). The desk did not run.` }
    }
  } catch (error) {
    return { ok: false, code: 'AI_BUDGET_UNAVAILABLE', message: error instanceof Error ? error.message : 'AI usage budget could not be reserved' }
  }

  // Use the organization's own key. Look it up after the budget gate and before the reservation is spent.
  let credentialVault: Record<string, unknown> | undefined
  try {
    const credential = await resolveDeskAiCredential(input.orgId, choice.provider)
    if (credential.found) credentialVault = credential.vault
    else if (process.env.ALLOW_PLATFORM_ENV_CREDENTIALS !== 'true') {
      await settleReservation(input.orgId, reservationId, 0)
      return { ok: false, code: 'MISSING_CREDENTIALS', message: missingDeskAiKeyMessage(choice.provider) }
    }
  } catch (error) {
    await settleReservation(input.orgId, reservationId, 0)
    return { ok: false, code: 'AI_CREDENTIAL_UNAVAILABLE', message: error instanceof Error ? error.message : 'The organization\'s AI credential could not be loaded' }
  }

  type DeskCallResult = { output: Record<string, unknown>; error?: { message: string; code?: string } }
  let result: DeskCallResult
  try {
    if (tools.kind === 'ready') {
      // Tools need the organization's own AI key: the platform key is never lent to a tool run.
      const apiKey = String(credentialVault?.api_key || credentialVault?.apiKey || '')
      if (!apiKey) {
        await settleReservation(input.orgId, reservationId, 0)
        return { ok: false, code: 'MISSING_CREDENTIALS', message: missingDeskAiKeyMessage(choice.provider) }
      }
      const loop = await runWorkflowToolLoop({
        orgId: input.orgId, projectId: tools.projectId, executionId: input.runId, actorUserId: tools.actorUserId,
        bindings: tools.bindings,
        config: { provider: choice.provider as 'openai' | 'anthropic', model, apiKey, temperature: 0.4, maxTokens },
        systemPrompt: String(data.systemPrompt), userMessage: String(data.userMessage),
        maxIterations: TOOL_DEFAULT_ITERATIONS, tokenCeiling: tokens,
        estimatedInputTokens: estimate?.estimatedInputTokens ?? 327_680,
        signal: input.signal ?? AbortSignal.timeout(120_000),
      })
      result = loop.ok
        ? { output: { response: loop.answer, model, provider: choice.provider, usage: { ...loop.usage, allowServerPricingScopeFallback: false }, toolsUsed: loop.actions, proposalsCreated: loop.proposals } }
        : { output: loop.usage ? { usage: { ...loop.usage, allowServerPricingScopeFallback: false } } : {}, error: { message: loop.message, code: loop.code } }
    } else {
      result = await aiAgentExecutor.execute({
        node: { id: `office-${input.stepKey}`, type: 'ai_agent', data },
        context,
        credentialVault,
        orgId: input.orgId,
        projectId: '',
        executionId: input.runId,
        signal: input.signal ?? AbortSignal.timeout(120_000),
      } as Parameters<typeof aiAgentExecutor.execute>[0])
    }
  } catch (error) {
    // A throw must not leave the reserved tokens counting against the daily budget.
    await settleReservation(input.orgId, reservationId, tokens)
    return { ok: false, code: 'AI_ERROR', message: error instanceof Error ? error.message : 'The model call failed' }
  }

  const failed = Boolean(result.error)
  try {
    await finalizeAiRunBudget(input.orgId, reservationId, failed ? tokens : reportedWorkflowAiUsageTokens(result.output, tokens), failed ? 'failed' : 'completed', extractAiUsageDetails(result.output))
  } catch {
    // The provider call already returned; the reservation is left for reconciliation.
  }
  if (result.error) return { ok: false, message: result.error.message, code: result.error.code ?? 'AI_ERROR' }
  await countAgentSpend(input.orgId, input.agentId, reservationId)
  const response = String(result.output.response ?? '').trim()
  if (!response) return { ok: false, code: 'AI_EMPTY_RESPONSE', message: 'The model returned an empty answer. The desk did not produce output.' }
  const usage = (result.output.usage && typeof result.output.usage === 'object' ? result.output.usage : {}) as Record<string, unknown>
  return { ok: true, response, model: String(result.output.model ?? model), provider: String(result.output.provider ?? choice.provider), tokens: reportedWorkflowAiUsageTokens(result.output, tokens), usage, ...(fallbackUsed ? { fallbackUsed: true } : {}), ...(tools.kind === 'ready' ? { toolsUsed: (result.output.toolsUsed as Array<{ tool: string; ok: boolean }>) ?? [], proposalsCreated: Number(result.output.proposalsCreated ?? 0) } : {}) }
}

async function settleReservation(orgId: string, reservationId: string, actualTokens: number): Promise<void> {
  try {
    await finalizeAiRunBudget(orgId, reservationId, actualTokens, 'failed')
  } catch {
    // Left for reconciliation, as with a normal run.
  }
}

/** Add what the provider priced for this call to the employee's month. Calls it could not price are not counted. */
async function countAgentSpend(orgId: string, agentId: string | undefined, reservationId: string): Promise<void> {
  if (!agentId) return
  try {
    const { data } = await supabaseAdmin
      .from('ai_budget_reservations')
      .select('estimated_cost_microusd,cost_status')
      .eq('org_id', orgId)
      .eq('run_id', reservationId)
      .maybeSingle()
    const row = data as { estimated_cost_microusd?: number | string | null; cost_status?: string } | null
    if (row?.cost_status === 'priced') await recordAgentSpend(orgId, agentId, Number(row.estimated_cost_microusd ?? 0))
  } catch (error) {
    logger.error({ orgId, agentId, error }, 'Agent spend could not be counted')
  }
}
