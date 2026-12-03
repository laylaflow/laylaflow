// ===== Virtual Office — run a desk agent on a real model =====
//
// Reuses the canvas AI engine (aiAgentExecutor) so model policy, keys, pricing and the
// organization's AI token budget behave exactly like a canvas AI step. The reservation
// is made here, as the canvas engine does around its own AI nodes, and settled with
// what the provider reported. Nothing is invented: any failure comes back as a message.

import { aiAgentExecutor } from '@/services/node-executors/ai'
import { estimateWorkflowAiNodeBudget, estimateWorkflowAiNodeTokenEstimate, reserveAiRunBudget, finalizeAiRunBudget, reportedWorkflowAiUsageTokens, extractAiUsageDetails } from '@/services/ai-budget'
import { gateAiModel } from '@/services/ai-model-gate'
import { normalizeAiModelId } from '@/services/ai-models'
import { resolveDeskAiCredential, missingDeskAiKeyMessage } from './desk-ai-credential'
import { UNSUPPORTED_DESK_MODEL_CODE, unsupportedDeskModelMessage } from './desk-model-options'
import { resolveDeskModel, buildDeskSystemPrompt, buildDeskUserMessage, type DeskPromptInput } from './desk-agent-model'

export interface DeskAgentRunInput extends DeskPromptInput {
  orgId: string
  runId: string
  stepKey: string
  agentModel: string
  maxTokens?: number
  signal?: AbortSignal
}

export type DeskAgentRunResult =
  | { ok: true; response: string; model: string; provider: string; tokens: number; usage: Record<string, unknown> }
  | { ok: false; message: string; code: string }

export async function runDeskAgentOnModel(input: DeskAgentRunInput): Promise<DeskAgentRunResult> {
  const choice = resolveDeskModel(input.agentModel)
  // An unsupported model name never runs and never reserves budget: the owner must pick a model.
  if (!choice) return { ok: false, code: UNSUPPORTED_DESK_MODEL_CODE, message: unsupportedDeskModelMessage(input.agentModel) }
  const maxTokens = Math.max(256, Math.min(4096, input.maxTokens ?? 1500))
  const data: Record<string, unknown> = {
    provider: choice.provider,
    model: choice.model,
    systemPrompt: buildDeskSystemPrompt(input),
    userMessage: buildDeskUserMessage(input),
    maxTokens,
    temperature: 0.4,
  }
  const context: Record<string, unknown> = { subject: input.subject, trigger: input.trigger }
  const reservationId = `office:${input.runId}:${input.stepKey}`
  const model = normalizeAiModelId(choice.provider, choice.model)
  const tokens = estimateWorkflowAiNodeBudget('ai_agent', data, context)
  const estimate = estimateWorkflowAiNodeTokenEstimate('ai_agent', data, context)

  try {
    // A desk makes one plain completion with no tool loop, so the model needs chat only. The 'agent' task also
    // demands provider tool calling, which would refuse every Gemini model for a call that never uses tools.
    const gate = await gateAiModel({ orgId: input.orgId, provider: choice.provider, model: model || 'gpt-4o-mini', estimatedInputTokens: estimate?.estimatedInputTokens ?? 327_680, maxOutputTokens: estimate?.maxOutputTokensPerCall ?? tokens, task: 'workflow' })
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

  let result: Awaited<ReturnType<typeof aiAgentExecutor.execute>>
  try {
    result = await aiAgentExecutor.execute({
      node: { id: `office-${input.stepKey}`, type: 'ai_agent', data },
      context,
      credentialVault,
      orgId: input.orgId,
      projectId: '',
      executionId: input.runId,
      signal: input.signal ?? AbortSignal.timeout(120_000),
    } as Parameters<typeof aiAgentExecutor.execute>[0])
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
  const response = String(result.output.response ?? '').trim()
  if (!response) return { ok: false, code: 'AI_EMPTY_RESPONSE', message: 'The model returned an empty answer. The desk did not produce output.' }
  const usage = (result.output.usage && typeof result.output.usage === 'object' ? result.output.usage : {}) as Record<string, unknown>
  return { ok: true, response, model: String(result.output.model ?? model), provider: String(result.output.provider ?? choice.provider), tokens: reportedWorkflowAiUsageTokens(result.output, tokens), usage }
}

async function settleReservation(orgId: string, reservationId: string, actualTokens: number): Promise<void> {
  try {
    await finalizeAiRunBudget(orgId, reservationId, actualTokens, 'failed')
  } catch {
    // Left for reconciliation, as with a normal run.
  }
}
