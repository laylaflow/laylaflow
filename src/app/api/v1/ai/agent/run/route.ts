import { createHandlers, ok, badRequest, forbidden, serverError, rateLimited, serviceUnavailable, requireOrgRole } from '@/lib/api-handler'
import { NextResponse } from 'next/server'
import { supabaseAdmin, TABLES } from '@/lib/db'
import crypto from 'node:crypto'
import logger from '@/lib/logger'
import { sanitizeErrorMessage } from '@/lib/redaction'
import { createAgentRun } from '@/services/agent-service'
import { AgentToolBrokerError, buildAgentActionProposalTools, buildReadOnlyAgentTools } from '@/services/agent-tool-broker'
import { AgentMcpToolsError, buildMcpReadOnlyAgentTools, AGENT_MCP_MAX_SERVERS, isLendableMcpReadTool } from '@/services/agent-mcp-tools'
import type { LLMConfig, ReActResult } from '@/services/ai-orchestrator'
import { checkRateLimit } from '@/services/rate-limiter'
import { readBoundedRequestJson } from '@/services/http-utils'
import { createTraceRecorder, stopReasonFor } from '@/services/agent-run-trace'
import { buildSystemPrompt, DEFAULT_SYSTEM_PROMPT_TEMPLATE, getOfficeAgentRole, listOfficeAgentRolesStrict, OfficeAgentRolesUnavailableError, officeToolPermissionMatches, type OfficeAgentRole } from '@/services/office-agent-roles'
import type { DelegationSpecialist } from '@/services/agent-delegation'
import { agentRunProvider, assertAgentRunActive, finishAgentRunAudit, startAgentRunAudit } from '@/services/agent-run-audit'
import { normalizeAiModelId } from '@/services/ai-models'
import { providerErrorCode } from '@/services/llm-provider-error'
import { finalizeAiRunBudget, markAiRunProviderOutcomeUnknown, reserveAiRunBudget, type AiBudgetReservationResult } from '@/services/ai-budget'
import { AiModelPolicyUnavailableError, loadAiModelPolicy } from '@/services/ai-model-policy'
import { AgentSettingsUnavailableError, loadAgentSettings } from '@/services/agent-settings'
import { AgentToolPolicyUnavailableError, DEFAULT_AGENT_TOOL_POLICY, limitToolCalls, loadAgentToolPolicy, type AgentToolPolicy } from '@/services/agent-tool-policy'
import { buildProposeMemoryTool } from '@/services/agent-memory-tool'
import { SupabaseMemoryStore } from '@/services/agent-memory-supabase-store'
import { RunExtensionError, settlementUsage, buildRunDelegationTool, buildRunTaskBoardTool, prepareRunMemory } from '@/services/agent-run-extensions'
import { SupabaseTaskBoardStore } from '@/services/agent-task-board'
import { AGENT_RUN_DEADLINE_MS } from '@/services/agent-run-limits'
import { checkAiModelTask } from '@/services/ai-model-catalog'
import { AiModelPolicyRefusedError, assertModelStillAllowed } from '@/services/ai-model-gate'
import { loadStoredProviderKeys, type StoredProviderKeys } from '@/services/ai-fallback-credentials'
import { describeRouteRefusal, planModelRoute, runWithModelRoute, RouteExhaustedError, type RoutePlan } from '@/services/ai-routing'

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
    if (body.useMemory !== undefined && typeof body.useMemory !== 'boolean') return badRequest('useMemory must be true or false')
    if (body.delegation !== undefined && typeof body.delegation !== 'boolean') return badRequest('delegation must be true or false')
    // Set by the Virtual Office hire flow so approvals this run proposes follow the role's escalation rules.
    // It only ever points at a role of this organization, and it grants nothing.
    let officeRoleId: string | undefined
    let officeRolesForDelegation: OfficeAgentRole[] = []
    if (body.officeRoleId !== undefined) {
      if (typeof body.officeRoleId !== 'string' || body.officeRoleId.length > 200) return badRequest('officeRoleId must be a role id')
      const officeRole = await getOfficeAgentRole(body.officeRoleId, ctx.orgId)
      if (!officeRole) return badRequest('officeRoleId does not match an agent role in this organization')
      officeRoleId = officeRole.id
      if (body.delegation === true) {
        try { officeRolesForDelegation = await listOfficeAgentRolesStrict(ctx.orgId) }
        catch (error) { if (error instanceof OfficeAgentRolesUnavailableError) return serviceUnavailable('Office employee hierarchy is temporarily unavailable'); throw error }
      }
    }
    if (body.useMemory === true || body.delegation === true) {
      // Both features are off until an owner or admin turns them on for the organization.
      try {
        const agentSettings = await loadAgentSettings(ctx.orgId)
        if (body.useMemory === true && !agentSettings.memoryEnabled) return NextResponse.json({ success: false, error: 'Agent memory is not enabled for this organization', code: 'AGENT_MEMORY_DISABLED' }, { status: 403 })
        if (body.delegation === true && !agentSettings.delegationEnabled) return NextResponse.json({ success: false, error: 'Agent delegation is not enabled for this organization', code: 'AGENT_DELEGATION_DISABLED' }, { status: 403 })
      } catch (error) {
        if (error instanceof AgentSettingsUnavailableError) return serviceUnavailable('Agent settings are temporarily unavailable')
        return serverError('Unable to evaluate agent settings')
      }
    }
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
    // Organization tool policy, enforced here before any tool exists. Unreadable policy refuses the run (fail closed).
    // Read only when the run uses tools (the policy only governs tools, and a run without tools makes a single
    // model call), so a run that asks for no tools never depends on the settings table being readable.
    const usesTools = projectId !== undefined || credentialIds !== undefined || body.mcpServerIds !== undefined
    let toolPolicy: AgentToolPolicy
    try {
      toolPolicy = usesTools ? await loadAgentToolPolicy(ctx.orgId) : { ...DEFAULT_AGENT_TOOL_POLICY }
    } catch (error) {
      if (error instanceof AgentToolPolicyUnavailableError) return serviceUnavailable('Agent tool policy is temporarily unavailable')
      return serverError('Unable to evaluate the agent tool policy')
    }
    if (toolPolicy.maxIterations !== null && maxIterationsValue > toolPolicy.maxIterations) {
      return NextResponse.json({ success: false, error: `Your organization limits agent runs to ${toolPolicy.maxIterations} iterations`, code: 'AGENT_POLICY_MAX_ITERATIONS' }, { status: 403 })
    }
    if (body.mcpServerIds !== undefined && !toolPolicy.mcpEnabled) {
      return NextResponse.json({ success: false, error: 'MCP tools are disabled for agents in this organization', code: 'AGENT_POLICY_MCP_DISABLED' }, { status: 403 })
    }

    const config: LLMConfig = {
      provider: providerValue as LLMConfig['provider'],
      model: providerValue === 'local' ? String(model || 'llama3.1') : normalizeAiModelId(providerValue, String(model || (providerValue === 'anthropic' ? 'claude-sonnet-5-5' : 'gpt-4o-mini'))),
      apiKey: String(apiKey || ''),
      baseUrl: providerValue === 'local' ? process.env.LOCAL_LLM_BASE_URL : undefined,
      temperature: temperatureValue,
      maxTokens: maxTokensValue,
    }

    let serverTools: import('@/services/ai-orchestrator').ToolDef[] = []
    let brokerReadTools: import('@/services/ai-orchestrator').ToolDef[] = []
    // Read-only MCP tools a sub-agent may be lent. Propose-only MCP tools are never in here.
    let mcpReadTools: import('@/services/ai-orchestrator').ToolDef[] = []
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
        const toolParams = { orgId: ctx.orgId, userId: ctx.userId, projectId, credentialIds: credentialIds as string[], runId, allowedIntegrations: toolPolicy.allowedIntegrations, allowedResources: toolPolicy.allowedResources }
        const readTools = await buildReadOnlyAgentTools({ ...toolParams, signal: req.signal })
        const proposalTools = toolPolicy.proposalsEnabled ? await buildAgentActionProposalTools(toolParams) : []
        brokerReadTools = readTools
        serverTools = [...readTools, ...proposalTools]
        if (serverTools.length === 0) {
          throw new AgentToolBrokerError('Selected credentials do not expose supported read tools or approval-proposal operations.', 'NO_SUPPORTED_TOOLS')
        }
      } catch (error) {
        if (error instanceof AgentToolBrokerError) {
          if (error.code === 'POLICY_DENIED') return NextResponse.json({ success: false, error: error.message, code: 'AGENT_POLICY_INTEGRATION_DENIED' }, { status: 403 })
          if (error.code === 'INVALID_SCOPE') return forbidden(error.message)
          if (error.code === 'DATABASE_UNAVAILABLE') return serviceUnavailable('Agent tools are temporarily unavailable')
          return badRequest(error.message)
        }
        logger.error({ runId, userId: ctx.userId, projectId, error }, 'Failed to initialize agent tools')
        return serverError('Unable to initialize selected agent tools')
      }
    }

    if (body.mcpServerIds !== undefined) {
      // MCP servers are organization-level integrations that can hold credentials. Like project
      // credentials, only owners and admins may hand them to an agent. Only tools an admin enabled
      // as read-only run directly. A data-changing tool is never run by the agent: only if an admin also switched
      // on "agents may propose" does the model get a propose-only tool that queues the call for human review.
      const denied = requireOrgRole(ctx, ['owner', 'admin'])
      if (denied) return denied
      const mcpServerIds = body.mcpServerIds
      if (!Array.isArray(mcpServerIds) || mcpServerIds.length < 1 || mcpServerIds.length > AGENT_MCP_MAX_SERVERS
        || mcpServerIds.some((id) => typeof id !== 'string' || !id.trim())) {
        return badRequest(`mcpServerIds must list 1–${AGENT_MCP_MAX_SERVERS} MCP server ids`)
      }
      try {
        const mcpTools = await buildMcpReadOnlyAgentTools({ orgId: ctx.orgId, userId: ctx.userId, runId, serverIds: mcpServerIds as string[], signal: req.signal, allowedResources: toolPolicy.allowedResources })
        serverTools = [...serverTools, ...mcpTools]
        mcpReadTools = mcpTools.filter(isLendableMcpReadTool)
      } catch (error) {
        if (error instanceof AgentMcpToolsError) {
          if (error.code === 'INVALID_SCOPE' || error.code === 'RESOURCE_DENIED') return forbidden(error.message)
          if (error.code === 'UNREACHABLE') return serviceUnavailable(error.message)
          return badRequest(error.message)
        }
        logger.error({ runId, userId: ctx.userId, error }, 'Failed to initialize agent MCP tools')
        return serverError('Unable to initialize selected MCP tools')
      }
    }

    // Organization call cap: one shared allowance for every data-touching tool, including the ones lent to
    // sub-agents (they receive the wrapped tools, so they draw from the same allowance).
    const limited = limitToolCalls(serverTools, toolPolicy.maxToolCalls)
    serverTools = limited.tools
    const lendableReadTools = [...brokerReadTools, ...mcpReadTools].map((tool) => limited.wrapped.get(tool) ?? tool)
    // Office managers can delegate internal work to configured direct reports even when no external
    // integrations are attached. The child still receives only its server-built task-board tool;
    // external tools remain optional and are lent only when the role explicitly permits them.
    const hasOfficeDirectReports = officeRoleId !== undefined
      && officeRolesForDelegation.some(role => role.managerRoleId === officeRoleId)
    if (body.delegation === true && lendableReadTools.length === 0 && !hasOfficeDirectReports) {
      return badRequest('delegation needs read tools to lend to sub-agents: projectId and credentialIds that expose read tools, or mcpServerIds with read-only tools enabled')
    }

    // Opt-in memory: retrieved for this caller only, merged into the user-turn context
    // (never the system prompt), and counted in the estimate and budget below.
    let runContext = context as Record<string, unknown> | undefined
    let memorySystemNote: string | null = null
    let memoryIds: string[] = []
    if (body.useMemory === true) {
      try {
        const memory = await prepareRunMemory({ ctx, query: userMessage, context, config, runId })
        runContext = memory.context
        memorySystemNote = memory.systemNote
        memoryIds = memory.memoryIds
      } catch (error) {
        if (error instanceof RunExtensionError) return error.code === 'MEMORY_UNAVAILABLE' ? serviceUnavailable(error.message) : badRequest(error.message)
        return serverError('Unable to prepare agent memory')
      }
    }
    // With memory on, the agent may SUGGEST notes. Suggestions are pending until the person approves them.
    if (body.useMemory === true) {
      serverTools = [...serverTools, buildProposeMemoryTool({ orgId: ctx.orgId, userId: ctx.userId, role: ctx.role === 'owner' || ctx.role === 'admin' ? ctx.role : 'member', runId, deps: { store: new SupabaseMemoryStore() } })]
    }
    const effectiveSystemPrompt = `${String(systemPrompt || 'You are a helpful assistant.')}${memorySystemNote ? `\n\n${memorySystemNote}` : ''}`

    // Estimate once: the policy cost ceiling and the budget reservation use the same worst case.
    const contextChars = runContext === undefined ? 0 : JSON.stringify(runContext).length
    // The delegation and task-board tools are built after routing, so allow for their definitions here.
    const toolChars = (body.delegation === true ? 3_000 : 0) + (serverTools.length === 0 ? 0 : JSON.stringify(serverTools.map(tool => ({ name: tool.name, description: tool.description, parameters: tool.parameters }))).length)
    const estimatedInputTokens = Math.ceil((effectiveSystemPrompt.length + String(userMessage).length + contextChars + toolChars) / 3)
    // Every iteration re-sends the prompt, so the reservation covers each iteration's
    // prompt plus its completion allowance. History growth from tool results is bounded
    // by the loop's token ceiling, not by this estimate.
    const requestedBudgetTokens = Math.min(327680, Math.max(1, maxIterationsValue * (estimatedInputTokens + maxTokensValue)))

    // Governed model routing. With no organization policy the requested model is
    // used exactly as before and there is never an automatic fallback. If the
    // policy cannot be read the run is refused (fail closed): it may have
    // forbidden this model.
    let policy: Awaited<ReturnType<typeof loadAiModelPolicy>>
    try {
      policy = await loadAiModelPolicy(ctx.orgId)
    } catch (error) {
      if (error instanceof AiModelPolicyUnavailableError) return serviceUnavailable('AI model policy is temporarily unavailable')
      return serverError('Unable to evaluate the AI model policy')
    }
    let plan: RoutePlan = { candidates: [{ provider: config.provider, model: config.model, role: 'primary', estimatedCostMicrousd: null }], rejected: [] }
    // Fallback to another provider needs that provider's key. Owners and admins (who may already manage
    // stored credentials) can fall back to the organization's single stored key for the provider; for
    // everyone else the caller's own key stays the only key, so fallback stays within its provider.
    let storedKeys: StoredProviderKeys = new Map()
    if (policy && config.provider !== 'local' && requireOrgRole(ctx, ['owner', 'admin']) === null) {
      storedKeys = await loadStoredProviderKeys(ctx.orgId, new Set([config.provider]))
    }
    const taskGate = checkAiModelTask({ provider: config.provider, model: config.model, task: 'agent', estimatedInputTokens, maxOutputTokens: maxTokensValue })
    if (!taskGate.ok) return NextResponse.json({ success: false, error: taskGate.message, code: taskGate.code }, { status: 403 })
    if (config.provider === 'local' && !policy) {
      plan = { candidates: [{ provider: 'local', model: config.model, role: 'primary', estimatedCostMicrousd: null }], rejected: [] }
    } else {
      plan = planModelRoute({
        primary: { provider: config.provider, model: config.model },
        estimatedInputTokens,
        maxOutputTokens: maxTokensValue,
        policy,
        task: 'agent',
        // The caller's key is only ever sent to the provider it was issued for; another provider
        // is a candidate only when the organization has exactly one stored key for it.
        hasCredential: (candidateProvider) => candidateProvider === config.provider || storedKeys.has(candidateProvider),
      })
      if (plan.candidates.length === 0) {
        const refusal = describeRouteRefusal(plan)
        return NextResponse.json({ success: false, error: refusal.message, code: refusal.code }, { status: 403 })
      }
    }
    const primaryModel = plan.candidates[0].model

    // Resolve the reporting graph from active, same-organization roles. The model
    // receives only its direct reports; nested managers receive only their own.
    const officeSpecialistsByManager = new Map<string, DelegationSpecialist[]>()
    if (officeRoleId && officeRolesForDelegation.length > 0) {
      const departmentIds = [...new Set(officeRolesForDelegation.map(role => role.departmentId).filter((id): id is string => Boolean(id)))]
      const organizationResult = await supabaseAdmin.from(TABLES.organizations).select('name').eq('id', ctx.orgId).maybeSingle()
      let departmentRows: Record<string, unknown>[] = []
      let departmentError: unknown = null
      if (departmentIds.length > 0) {
        const departmentResult = await supabaseAdmin.from('virtual_office_departments').select('id,name').eq('org_id', ctx.orgId).in('id', departmentIds).eq('status', 'active')
        departmentRows = (departmentResult.data || []) as Record<string, unknown>[]
        departmentError = departmentResult.error
      }
      if (organizationResult.error || departmentError) {
        logger.warn({ orgId: ctx.orgId, organizationError: organizationResult.error, departmentError }, 'Could not load all office context for specialist prompts')
      }
      const workspaceName = String((organizationResult.data as { name?: unknown } | null)?.name || 'your workspace')
      const departmentById = new Map(departmentRows.map(row => [String(row.id), String(row.name || 'Unassigned department')]))
      const roleById = new Map(officeRolesForDelegation.map(role => [role.id, role]))
      const directReportsByManager = new Map<string, OfficeAgentRole[]>()
      for (const role of officeRolesForDelegation) {
        if (!role.managerRoleId) continue
        const reports = directReportsByManager.get(role.managerRoleId) ?? []
        if (reports.length < 20) reports.push(role)
        directReportsByManager.set(role.managerRoleId, reports)
      }
      for (const [managerId, directReports] of directReportsByManager) {
        officeSpecialistsByManager.set(managerId, directReports.map(role => ({
          id: role.id,
          name: role.name,
          roleType: role.roleType,
          systemPrompt: buildSystemPrompt(role.systemPromptTemplate || DEFAULT_SYSTEM_PROMPT_TEMPLATE, {
            agentName: role.name,
            agentRole: role.roleType.replace(/_/g, ' '),
            workspaceName,
            injectedKbContext: '',
            toolPermissions: role.toolPermissions,
            departmentName: role.departmentId ? departmentById.get(role.departmentId) || 'Unassigned department' : 'Unassigned department',
            managerName: roleById.get(role.managerRoleId || '')?.name || 'office owner',
          }),
          // The permission matrix stores human capability keys ("gmail.read", as
          // seeded by the starter office packs) or exact hashed tool names.
          // officeToolPermissionMatches understands both vocabularies; unknown or
          // unconfigured tools are never lent to a specialist.
          allowedToolNames: lendableReadTools.filter(tool => officeToolPermissionMatches(tool.name, role.toolPermissions)).slice(0, 20).map(tool => tool.name),
          // Per-specialist model: a manager can run a smart model while a
          // specialist runs a fast/cheap one. Only honored when the role opts in;
          // the policy gate re-checks the model before each child request.
          ...(role.usePreferredModel && role.preferredModel
            ? { model: role.preferredModel, ...(role.preferredProvider ? { provider: role.preferredProvider } : {}) }
            : {}),
        })))
      }
    }

    // One absolute deadline governs the root loop and every delegated descendant.
    const runDeadlineAt = Date.now() + AGENT_RUN_DEADLINE_MS

    // Delegation: children use the model the policy approved for the parent and
    // may only be lent this run's read tools.
    if (body.delegation === true) {
      // The board is shared by this run and its sub-agents only: it is keyed by this org and this run id.
      const board = new SupabaseTaskBoardStore()
      // Sub-agents run on the same model; the policy is re-read before each of their model requests too.
      const delegationTool = buildRunDelegationTool({
        orgId: ctx.orgId, runId, config: { ...config, model: primaryModel }, readTools: lendableReadTools,
        beforeModelCall: record => assertModelStillAllowed({ orgId: ctx.orgId, provider: config.provider, model: record.model || primaryModel, estimatedInputTokens, maxOutputTokens: maxTokensValue, task: 'agent' }),
        signal: req.signal, deadlineAt: runDeadlineAt, board,
        specialists: officeRoleId ? officeSpecialistsByManager.get(officeRoleId) : undefined,
        specialistsForRole: roleId => officeSpecialistsByManager.get(roleId) ?? [],
      })
      if (delegationTool) serverTools = [...serverTools, delegationTool, buildRunTaskBoardTool({ orgId: ctx.orgId, runId, store: board })]
    }

    // Each attempt reserves under its own id so a failed attempt can be settled
    // without touching the attempt that eventually serves the request.
    const budgetRunIdFor = (attemptIndex: number) => (attemptIndex === 0 ? runId : `${runId}:fb${attemptIndex}`)
    let lastBudget: AiBudgetReservationResult | null = null
    const budgetMessage = (budget: AiBudgetReservationResult | null) => budget
      ? budget.message ?? `Daily AI token budget reached (${budget.used_tokens.toLocaleString()} of ${budget.daily_limit.toLocaleString()} tokens reserved or used). Ask an organization admin to adjust the limit.`
      : 'Daily AI token budget reached. Ask an organization admin to adjust the limit.'
    // Failed attempts are settled by the routing callbacks below, so the final
    // audit must not settle a reservation again.
    let reservationToSettle: string | null = null
    // One recorder per model attempt; only the attempt that ran last is written.
    let traceRecorder = createTraceRecorder()
    // Live usage of the attempt in progress (replaced when the next attempt starts).
    let attemptUsage: ReActResult['totalTokens'] | undefined
    try {
      // Persist a metadata-only run record before the model or tools execute.
      // Prompts, API keys, tool arguments, observations and model reasoning are
      // deliberately excluded from the durable audit trail.
      await startAgentRunAudit({
        runId,
        orgId: ctx.orgId,
        userId: ctx.userId,
        projectId: typeof projectId === 'string' ? projectId : undefined,
        officeRoleId,
        provider: config.provider,
        model: primaryModel,
        enabledToolCount: serverTools.length,
      })
      const routed = await runWithModelRoute({
        plan,
        reserve: async (candidate, attemptIndex) => {
          attemptUsage = undefined // a new attempt starts with no usage of its own
          const budget = await reserveAiRunBudget(ctx.orgId, budgetRunIdFor(attemptIndex), requestedBudgetTokens, { operation: 'agent_playground', provider: candidate.provider, model: candidate.model })
          lastBudget = budget
          return budget.allowed
        },
        finalizeFailed: async (_candidate, attemptIndex, attemptError) => {
          // A missing provider response is an unknown billing outcome: the provider may have
          // accepted the request. Do not mark the reservation failed/released; leave it reserved
          // until provider usage can be reconciled rather than silently freeing the allowance.
          if (providerErrorCode(attemptError) === 'PROVIDER_OUTCOME_UNKNOWN') {
            await markAiRunProviderOutcomeUnknown(ctx.orgId, budgetRunIdFor(attemptIndex))
            logger.warn({ runId, budgetRunId: budgetRunIdFor(attemptIndex), provider: _candidate.provider, model: _candidate.model }, 'Provider outcome is unknown; AI budget reservation remains held for operator reconciliation')
            return
          }
          // Requests with provider request ids keep those ids for invoice matching.
          const partial = attemptUsage && attemptUsage.providerRequestIds.length > 0 ? settlementUsage(attemptUsage) : {}
          await finalizeAiRunBudget(ctx.orgId, budgetRunIdFor(attemptIndex), 0, 'failed', partial)
        },
        attempt: (candidate) => createAgentRun({
          usageSink: usage => { attemptUsage = usage },
          onStep: (traceRecorder = createTraceRecorder()).onStep,
          config: candidate.provider === config.provider
            ? { ...config, model: candidate.model }
            : { provider: candidate.provider as LLMConfig['provider'], model: candidate.model, apiKey: storedKeys.get(candidate.provider) || '', temperature: temperatureValue, maxTokens: maxTokensValue },
          systemPrompt: effectiveSystemPrompt,
          userMessage: String(userMessage),
          // Tool functions and credential bindings are constructed only on the
          // server after verifying project/org scope. Exposed operations are
          // explicitly reviewed read operations and proposal-only write capabilities.
          tools: serverTools,
          maxIterations: maxIterationsValue,
          context: runContext,
          // The run may not spend more than was reserved for it (plus a small slack for message framing).
          tokenCeiling: requestedBudgetTokens + 256,
          // A client that disconnects or cancels stops the run at the next step, and no run outlives the deadline.
          signal: req.signal,
          deadlineAt: runDeadlineAt,
          // The policy is re-read before every later model request, so a change made while the run is
          // working (or a policy that becomes unreadable) stops it before the next provider call.
          beforeProviderCall: async () => {
            await assertAgentRunActive({ runId, orgId: ctx.orgId, userId: ctx.userId })
            await assertModelStillAllowed({ orgId: ctx.orgId, provider: candidate.provider, model: candidate.model, estimatedInputTokens, maxOutputTokens: maxTokensValue, task: 'agent' })
          },
        }),
      })
      const { result, used, usedIndex, attempts } = routed
      reservationToSettle = budgetRunIdFor(usedIndex)
      const actions = result.iterations.flatMap((iteration) => {
        if (!iteration.action) return []
        const separator = iteration.action.indexOf('(')
        const toolName = separator < 0 ? iteration.action : iteration.action.slice(0, separator)
        return [{ toolName, observation: iteration.observation || '' }]
      })
      const auditCommitted = await finishAgentRunAudit({
        runId, orgId: ctx.orgId, userId: ctx.userId, status: 'completed', toolCount: actions.length,
        promptTokens: result.totalTokens.promptTokens, completionTokens: result.totalTokens.completionTokens,
        totalTokens: result.totalTokens.totalTokens, cacheReadInputTokens: result.totalTokens.cacheReadInputTokens, cacheWrite5mInputTokens: result.totalTokens.cacheWrite5mInputTokens, cacheWrite1hInputTokens: result.totalTokens.cacheWrite1hInputTokens, cacheWrite30mInputTokens: result.totalTokens.cacheWrite30mInputTokens, cacheWrite12hInputTokens: result.totalTokens.cacheWrite12hInputTokens, usageReported: result.totalTokens.usageReported, providerRequestIds: result.totalTokens.providerRequestIds, pricingRegion: result.totalTokens.pricingRegion, pricingTier: result.totalTokens.pricingTier, pricingRateType: result.totalTokens.pricingRateType, allowServerPricingScopeFallback: false, budgetReserved: true,
        budgetRunId: reservationToSettle,
        trace: traceRecorder.build({ stopReason: 'answered', usageReported: result.totalTokens.usageReported, attempts }),
        ...(policy ? { provider: agentRunProvider(used.provider), model: used.model, routing: attempts } : {}),
      })
      if (!auditCommitted) return serverError('Agent run was interrupted before its result could be committed')
      logger.info({ runId, userId: ctx.userId, projectId: typeof projectId === 'string' ? projectId : undefined, provider: used.provider, model: used.model, attempts: attempts.length, toolCount: serverTools.length, iterations: result.iterations.length, totalTokens: result.totalTokens.totalTokens }, 'AI agent run completed')
      return ok({
        finalAnswer: result.finalAnswer, actions, runId, totalTokens: result.totalTokens,
        ...(body.useMemory === true ? { memory: { used: memoryIds.length, ids: memoryIds } } : {}),
        toolPolicy: { directWritesEnabled: false, approvalProposalsEnabled: true, enabledToolCount: serverTools.length, enabledTools: serverTools.map((tool) => tool.name) },
        ...(policy ? { routing: { used: { provider: used.provider, model: used.model, role: used.role }, attempts } } : {}),
      })
    } catch (caught) {
      const routeError = caught instanceof RouteExhaustedError ? caught : null
      const err = routeError ? routeError.cause : caught
      // A budget refusal is not an agent failure: nothing was reserved for the refused attempt.
      const budgetRefused = routeError?.budgetBlocked === true
      const lastAttempt = routeError?.attempts[routeError.attempts.length - 1]
      try {
        await finishAgentRunAudit({
          runId, orgId: ctx.orgId, userId: ctx.userId, status: 'failed',
          errorCode: budgetRefused ? ((lastBudget as AiBudgetReservationResult | null)?.reason === 'monthly_plan' ? 'AI_PLAN_LIMIT_REACHED' : 'AI_DAILY_BUDGET_EXCEEDED') : err instanceof AiModelPolicyRefusedError ? err.code : (err as { code?: unknown } | null)?.code === 'AGENT_CANCELLED' || (err as { code?: unknown } | null)?.code === 'AGENT_DEADLINE' ? (err as { code: string }).code : err instanceof Error && err.message.includes('maximum') ? 'EXECUTION_LIMIT_REACHED' : routeError ? routeError.attempts[routeError.attempts.length - 1]?.code || 'AGENT_EXECUTION_FAILED' : 'AGENT_EXECUTION_FAILED',
          // Failed routed attempts already settled their own reservations. Only an
          // attempt that completed (and then failed to be recorded) is still open.
          budgetReserved: reservationToSettle !== null,
          ...(reservationToSettle !== null ? { budgetRunId: reservationToSettle } : {}),
          trace: traceRecorder.build({ stopReason: stopReasonFor(err, budgetRefused), attempts: routeError?.attempts }),
          ...(policy && routeError ? {
            ...(lastAttempt ? { provider: agentRunProvider(lastAttempt.provider), model: lastAttempt.model } : {}),
            routing: routeError.attempts,
          } : {}),
        })
      } catch (auditError) {
        logger.error({ runId, auditError }, 'Could not finalize failed agent run audit record')
      }
      logger.warn({ runId, userId: ctx.userId, projectId: typeof projectId === 'string' ? projectId : undefined, toolCount: serverTools.length, attempts: routeError?.attempts.length, error: sanitizeErrorMessage(err instanceof Error ? err.message : 'Unknown error') }, 'AI agent run failed')
      if (budgetRefused) return forbidden(budgetMessage(lastBudget))
      if (routeError?.attempts.some(attempt => attempt.code === 'PROVIDER_OUTCOME_UNKNOWN')) {
        return NextResponse.json({ success: false, error: 'The provider may have processed this request, but LaylaFlow did not receive its response. Check provider usage before retrying.', code: 'PROVIDER_OUTCOME_UNKNOWN' }, { status: 504 })
      }
      if (err instanceof AiModelPolicyRefusedError) {
        return NextResponse.json({ success: false, error: `${err.message} The run was stopped before its next model call.`, code: err.code }, { status: err.status })
      }
      if ((err as { code?: unknown } | null)?.code === 'AGENT_DEADLINE') return serverError('Agent reached its time limit')
      if ((err as { code?: unknown } | null)?.code === 'RUN_INTERRUPTED') return NextResponse.json({ success: false, error: 'Agent run was interrupted before it could finish', code: 'RUN_INTERRUPTED' }, { status: 409 })
      if ((err as { code?: unknown } | null)?.code === 'RUN_STATE_UNAVAILABLE') return NextResponse.json({ success: false, error: 'Agent run state is temporarily unavailable', code: 'RUN_STATE_UNAVAILABLE' }, { status: 503 })
      if (err instanceof Error && (err.message.includes('maximum iterations') || err.message.includes('maximum tool-call limit') || err.message.includes('maximum token budget'))) {
        return serverError('Agent reached its execution limit')
      }
      return serverError('Agent execution failed')
    }
  },
})

export const { POST } = handlers
