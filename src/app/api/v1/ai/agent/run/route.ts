import { createHandlers, ok, badRequest, forbidden, serverError, AuthContext, rateLimited, serviceUnavailable, requireOrgRole } from '@/lib/api-handler'
import crypto from 'node:crypto'
import logger from '@/lib/logger'
import { sanitizeErrorMessage } from '@/lib/redaction'
import { createAgentRun } from '@/services/agent-service'
import { AgentToolBrokerError, buildAgentActionProposalTools, buildReadOnlyAgentTools } from '@/services/agent-tool-broker'
import type { LLMConfig } from '@/services/ai-orchestrator'
import { checkRateLimit } from '@/services/rate-limiter'
import { readBoundedRequestJson } from '@/services/http-utils'
import { finishAgentRunAudit, startAgentRunAudit } from '@/services/agent-run-audit'
import { normalizeAiModelId } from '@/services/ai-models'
import { finalizeAiRunBudget, reserveAiRunBudget } from '@/services/ai-budget'

const handlers = createHandlers({
  async POST(req, ctx, _params) {
    try {
      const aiRate = await checkRateLimit(`ai-agent:${ctx.userId}`, 10, 60_000)
      if (!aiRate.allowed) return rateLimited(Math.max(1, Math.ceil((aiRate.resetAt - Date.now()) / 1000)))
    } catch {
      return serviceUnavailable('AI service temporarily unavailable')
    }

    let body: Record<string, unknown>
    try {
      body = await readBoundedRequestJson(req, 256 * 1024)
    } catch {
      return badRequest('Invalid JSON body')
    }

    const { provider, model, apiKey, baseUrl, temperature, maxTokens, systemPrompt, userMessage, maxIterations, context, projectId, credentialIds } = body
    if (body.tools !== undefined) return badRequest('Client-supplied tool definitions are not supported. Select project credentials to enable server-reviewed read tools and approval proposals.')

    if (!userMessage) return badRequest('userMessage is required')
    if (typeof userMessage !== 'string' || userMessage.length > 100_000) return badRequest('userMessage is too large')
    if (systemPrompt !== undefined && typeof systemPrompt !== 'string') return badRequest('systemPrompt must be a string')
    if (typeof systemPrompt === 'string' && systemPrompt.length > 50_000) return badRequest('systemPrompt is too large')
    if (context !== undefined) {
      try {
        if (Buffer.byteLength(JSON.stringify(context), 'utf8') > 256_000) return badRequest('context is too large')
      } catch {
        return badRequest('context must be valid JSON')
      }
    }
    if (!apiKey && !provider) return badRequest('API configuration is required')

    const providerValue = String(provider || 'openai')
    if (!['openai', 'anthropic', 'local'].includes(providerValue)) {
      return badRequest('Unsupported LLM provider')
    }
    // Unlike workflow-generation routes that use a server-configured provider
    // key, this endpoint currently operates in bring-your-own-key mode. Reject
    // a missing remote-provider key here instead of sending an empty Bearer or
    // x-api-key header and returning a confusing provider-side 500.
    if (providerValue !== 'local' && (typeof apiKey !== 'string' || !apiKey.trim())) {
      return badRequest('An API key is required for the selected provider')
    }
    if (typeof apiKey === 'string' && apiKey.length > 5000) return badRequest('apiKey is too large')
    if (model !== undefined && (typeof model !== 'string' || !model.trim() || model.length > 200)) return badRequest('model must be a non-empty string up to 200 characters')

    if (providerValue !== 'local' && baseUrl) {
      return badRequest('Custom baseUrl is only supported for the explicitly configured local provider')
    }
    if (providerValue === 'local') {
      const configuredLocalUrl = process.env.LOCAL_LLM_BASE_URL
      if (!configuredLocalUrl) return badRequest('Local LLM provider is not configured')
    }

    const temperatureValue = temperature === undefined ? 0.7 : Number(temperature)
    const maxTokensValue = maxTokens === undefined ? 2048 : Number(maxTokens)
    const maxIterationsValue = maxIterations === undefined ? 10 : Number(maxIterations)
    if (!Number.isFinite(temperatureValue) || temperatureValue < 0 || temperatureValue > 2) return badRequest('temperature must be between 0 and 2')
    if (!Number.isInteger(maxTokensValue) || maxTokensValue < 1 || maxTokensValue > 16384) return badRequest('maxTokens must be between 1 and 16384')
    if (!Number.isInteger(maxIterationsValue) || maxIterationsValue < 1 || maxIterationsValue > 20) return badRequest('maxIterations must be between 1 and 20')

    const config: LLMConfig = {
      provider: providerValue as LLMConfig['provider'],
      model: providerValue === 'local' ? String(model || 'llama3.1') : normalizeAiModelId(providerValue, String(model || (providerValue === 'anthropic' ? 'claude-sonnet-5-5' : 'gpt-4o-mini'))),
      apiKey: String(apiKey || ''),
      baseUrl: providerValue === 'local' ? process.env.LOCAL_LLM_BASE_URL : undefined,
      temperature: temperatureValue,
      maxTokens: maxTokensValue,
    }

    let serverTools: import('@/services/ai-orchestrator').ToolDef[] = []
    const runId = crypto.randomUUID()
    if (projectId !== undefined || credentialIds !== undefined) {
      // Agent tools read live data (inboxes, CRMs, repositories) using the project's
      // stored credentials. Credential management is limited to owners and admins,
      // so using those credentials through the agent is too. Plain members can still
      // run the agent without tools, and can still run workflows.
      const denied = requireOrgRole(ctx, ['owner', 'admin'])
      if (denied) return denied
      if (typeof projectId !== 'string' || !projectId.trim() || !Array.isArray(credentialIds)
        || credentialIds.length < 1 || credentialIds.length > 10
        || credentialIds.some((id) => typeof id !== 'string' || !id.trim())) {
        return badRequest('projectId and 1–10 credentialIds are required to enable agent tools')
      }
      try {
        const toolParams = { orgId: ctx.orgId, userId: ctx.userId, projectId, credentialIds: credentialIds as string[], runId }
        const readTools = await buildReadOnlyAgentTools({ ...toolParams, signal: req.signal })
        const proposalTools = await buildAgentActionProposalTools(toolParams)
        serverTools = [...readTools, ...proposalTools]
        if (serverTools.length === 0) {
          throw new AgentToolBrokerError('Selected credentials do not expose supported read tools or approval-proposal operations.', 'NO_SUPPORTED_TOOLS')
        }
      } catch (error) {
        if (error instanceof AgentToolBrokerError) {
          if (error.code === 'INVALID_SCOPE') return forbidden(error.message)
          if (error.code === 'DATABASE_UNAVAILABLE') return serviceUnavailable('Agent tools are temporarily unavailable')
          return badRequest(error.message)
        }
        logger.error({ runId, userId: ctx.userId, projectId, error }, 'Failed to initialize agent tools')
        return serverError('Unable to initialize selected agent tools')
      }
    }

    let budgetReserved = false
    let budgetFinalized = false
    try {
      // Persist a metadata-only run record before the model or tools execute.
      // Prompts, API keys, tool arguments, observations and model reasoning are
      // deliberately excluded from the durable audit trail.
      await startAgentRunAudit({
        runId,
        orgId: ctx.orgId,
        userId: ctx.userId,
        projectId: typeof projectId === 'string' ? projectId : undefined,
        provider: config.provider,
        model: config.model,
        enabledToolCount: serverTools.length,
      })
      const contextChars = context === undefined ? 0 : JSON.stringify(context).length
      const estimatedInputTokens = Math.ceil((String(systemPrompt || '').length + String(userMessage).length + contextChars) / 3)
      const requestedBudgetTokens = Math.min(327680, Math.max(1, estimatedInputTokens + maxTokensValue * maxIterationsValue))
      const budget = await reserveAiRunBudget(ctx.orgId, runId, requestedBudgetTokens, { operation: 'agent_playground', provider: config.provider, model: config.model })
      if (!budget.allowed) {
        await finishAgentRunAudit({ runId, orgId: ctx.orgId, userId: ctx.userId, status: 'failed', errorCode: 'AI_DAILY_BUDGET_EXCEEDED', budgetReserved: false })
        return forbidden(`Daily AI token budget reached (${budget.used_tokens.toLocaleString()} of ${budget.daily_limit.toLocaleString()} tokens reserved or used). Ask an organization admin to adjust the limit.`)
      }
      budgetReserved = true
      const result = await createAgentRun({
        config,
        systemPrompt: String(systemPrompt || 'You are a helpful assistant.'),
        userMessage: String(userMessage),
        // Tool functions and credential bindings are constructed only on the
        // server after verifying project/org scope. Exposed operations are
        // explicitly reviewed read operations and proposal-only write capabilities.
        tools: serverTools,
        maxIterations: maxIterationsValue,
        context: context as Record<string, unknown> | undefined,
      })
      const actions = result.iterations.flatMap((iteration) => {
        if (!iteration.action) return []
        const separator = iteration.action.indexOf('(')
        const toolName = separator < 0 ? iteration.action : iteration.action.slice(0, separator)
        return [{ toolName, observation: iteration.observation || '' }]
      })
      // Finalize the shared organization budget and standard-rate cost ledger
      // from the provider-reported usage accumulated across every agent iteration.
      // Missing/incomplete provider usage deliberately retains the full reservation.
      await finalizeAiRunBudget(ctx.orgId, runId, result.totalTokens.totalTokens, 'completed', {
        inputTokens: result.totalTokens.promptTokens,
        outputTokens: result.totalTokens.completionTokens,
        cacheReadInputTokens: result.totalTokens.cacheReadInputTokens,
        cacheWrite5mInputTokens: result.totalTokens.cacheWrite5mInputTokens,
        cacheWrite1hInputTokens: result.totalTokens.cacheWrite1hInputTokens,
        usageReported: result.totalTokens.usageReported,
      })
      budgetFinalized = true
      await finishAgentRunAudit({
        runId, orgId: ctx.orgId, userId: ctx.userId, status: 'completed', toolCount: actions.length,
        promptTokens: result.totalTokens.promptTokens, completionTokens: result.totalTokens.completionTokens,
        totalTokens: result.totalTokens.totalTokens, cacheReadInputTokens: result.totalTokens.cacheReadInputTokens, cacheWrite5mInputTokens: result.totalTokens.cacheWrite5mInputTokens, cacheWrite1hInputTokens: result.totalTokens.cacheWrite1hInputTokens, usageReported: result.totalTokens.usageReported, budgetReserved,
      })
      logger.info({ runId, userId: ctx.userId, projectId: typeof projectId === 'string' ? projectId : undefined, provider: config.provider, model: config.model, toolCount: serverTools.length, iterations: result.iterations.length, totalTokens: result.totalTokens.totalTokens }, 'AI agent run completed')
      return ok({ finalAnswer: result.finalAnswer, actions, runId, totalTokens: result.totalTokens, toolPolicy: { directWritesEnabled: false, approvalProposalsEnabled: true, enabledToolCount: serverTools.length, enabledTools: serverTools.map((tool) => tool.name) } })
    } catch (err) {
      if (budgetReserved && !budgetFinalized) {
        try {
          await finalizeAiRunBudget(ctx.orgId, runId, 0, 'failed')
          budgetFinalized = true
        } catch (budgetError) {
          logger.error({ runId, budgetError }, 'Could not finalize failed agent budget reservation')
        }
      }
      try {
        await finishAgentRunAudit({ runId, orgId: ctx.orgId, userId: ctx.userId, status: 'failed', errorCode: err instanceof Error && err.message.includes('maximum') ? 'EXECUTION_LIMIT_REACHED' : 'AGENT_EXECUTION_FAILED', budgetReserved })
      } catch (auditError) {
        logger.error({ runId, auditError }, 'Could not finalize failed agent run audit record')
      }
      logger.warn({ runId, userId: ctx.userId, projectId: typeof projectId === 'string' ? projectId : undefined, toolCount: serverTools.length, error: sanitizeErrorMessage(err instanceof Error ? err.message : 'Unknown error') }, 'AI agent run failed')
      if (err instanceof Error && (err.message.includes('maximum iterations') || err.message.includes('maximum tool-call limit'))) {
        return serverError('Agent reached its execution limit')
      }
      return serverError('Agent execution failed')
    }
  },
})

export const { POST } = handlers
