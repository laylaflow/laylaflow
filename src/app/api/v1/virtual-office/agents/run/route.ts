import { NextRequest } from 'next/server'
import { createHandlers, badRequest, notFound, serverError, requireOrgRole } from '@/lib/api-handler'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { requestLogger } from '@/lib/logger'
import { readBoundedRequestJson } from '@/services/http-utils'
import { loadStoredProviderKeys } from '@/services/ai-fallback-credentials'
import { buildSystemPrompt, DEFAULT_SYSTEM_PROMPT_TEMPLATE, getOfficeAgentRole } from '@/services/office-agent-roles'
import { buildAgentKnowledgeContext } from '@/services/office-agent-knowledge'
import { POST as runAgent } from '@/app/api/v1/ai/agent/run/route'

/**
 * POST /api/v1/virtual-office/agents/run
 *
 * Hire an office agent for a task: runs the chosen role (its prompt and tool
 * rulebook) through the standard governed agent run, so the run is budgeted,
 * policy-checked and audited, and its desk appears on the office floor while it works.
 *
 * Body: { roleId, task, provider?: 'openai' | 'anthropic', model?, projectId?, credentialIds? }
 * The provider key is the organization's single stored key for that provider (Credentials page).
 * Owner/admin only, because the run spends the organization's key.
 */
const PROVIDERS = ['openai', 'anthropic'] as const
type Provider = typeof PROVIDERS[number]

const handlers = createHandlers({
  async POST(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, 64 * 1024) } catch { return badRequest('Invalid or oversized JSON body') }

    const roleId = typeof body.roleId === 'string' ? body.roleId.trim() : ''
    const task = typeof body.task === 'string' ? body.task.trim() : ''
    if (!roleId) return badRequest('Choose an agent to hire')
    if (!task) return badRequest('Tell the agent what to do')
    if (task.length > 20_000) return badRequest('The task is too long (20,000 characters maximum)')
    if (body.provider !== undefined && !PROVIDERS.includes(body.provider as Provider)) return badRequest('provider must be openai or anthropic')
    if (body.model !== undefined && (typeof body.model !== 'string' || !body.model.trim() || body.model.length > 200)) return badRequest('model must be a non-empty string')

    const role = await getOfficeAgentRole(roleId, ctx.orgId)
    if (!role) return notFound('Agent role not found')
    if (role.status !== 'active') return badRequest(`${role.name} is disabled. Enable the role before hiring.`)

    // Use the provider the caller asked for, otherwise whichever one the organization has a key for.
    const keys = await loadStoredProviderKeys(ctx.orgId)
    const provider: Provider | undefined = (body.provider as Provider | undefined)
      ?? PROVIDERS.find(candidate => keys.has(candidate))
    const apiKey = provider ? keys.get(provider) : undefined
    if (!provider || !apiKey) {
      return badRequest('No AI key is available for agents. Add one OpenAI or Anthropic API key under Credentials (one key per provider), then hire again.')
    }

    const { data: org } = await supabaseAdmin.from(TABLES.organizations).select('name').eq('id', ctx.orgId).maybeSingle()
    const knowledge = await buildAgentKnowledgeContext({ orgId: ctx.orgId, knowledgeBaseIds: role.knowledgeBaseIds, task, openaiKey: keys.get('openai') })
    const systemPrompt = buildSystemPrompt(role.systemPromptTemplate || DEFAULT_SYSTEM_PROMPT_TEMPLATE, {
      agentName: role.name,
      agentRole: role.roleType.replace(/_/g, ' '),
      workspaceName: String((org as { name?: unknown } | null)?.name || 'your workspace'),
      injectedKbContext: knowledge.context,
      toolPermissions: role.toolPermissions,
    })

    const forwarded: Record<string, unknown> = {
      provider, apiKey, systemPrompt, userMessage: task, officeRoleId: role.id,
      ...(typeof body.model === 'string' ? { model: body.model.trim() } : {}),
    }
    if (body.projectId !== undefined || body.credentialIds !== undefined) {
      forwarded.projectId = body.projectId
      forwarded.credentialIds = body.credentialIds
    }

    const headers = new Headers(req.headers)
    headers.delete('content-length')
    headers.set('content-type', 'application/json')
    const target = new URL('/api/v1/ai/agent/run', req.url)
    const forwardedRequest = new NextRequest(target, { method: 'POST', headers, body: JSON.stringify(forwarded), signal: req.signal })
    try {
      log.info({ roleId: role.id, roleName: role.name, provider, knowledgePassages: knowledge.used }, 'Hiring office agent for a task')
      return await runAgent(forwardedRequest, { params: Promise.resolve({}) })
    } catch (error) {
      log.error({ error, roleId: role.id }, 'Office agent run failed to start')
      return serverError('Could not start the agent')
    }
  },
})

export const { POST } = handlers
