import { z } from 'zod'
import { supabaseAdmin, TABLES } from '@/lib/db'
import logger from '@/lib/logger'
import type { ToolDef } from './ai-orchestrator'
import { AllowedResourcesSchema, parseStoredResources, type AllowedResources } from './agent-resource-scope'

/**
 * Organization policy for agent runs (Phase 3.3), enforced on the server before tools exist:
 *  - which integrations agent tools may use (null = any),
 *  - whether MCP tools and action proposals are available at all,
 *  - a cap on data-touching tool calls per run INCLUDING its sub-agents,
 *  - a cap on iterations per run.
 * No stored policy means no extra restriction (today's behaviour). If the policy cannot be read, the run is
 * refused: it might have forbidden what the run asks for.
 */
export interface AgentToolPolicy {
  allowedIntegrations: string[] | null
  mcpEnabled: boolean
  proposalsEnabled: boolean
  maxToolCalls: number | null
  maxIterations: number | null
  /** Per-integration list of the only resources agent tools may touch; null = no resource limits. */
  allowedResources: AllowedResources
}

export const DEFAULT_AGENT_TOOL_POLICY: Readonly<AgentToolPolicy> = Object.freeze({
  allowedIntegrations: null, mcpEnabled: true, proposalsEnabled: true, maxToolCalls: null, maxIterations: null, allowedResources: null,
})

export class AgentToolPolicyUnavailableError extends Error {
  constructor() { super('Agent tool policy is unavailable'); this.name = 'AgentToolPolicyUnavailableError' }
}

const INTEGRATION_ID = /^[a-z0-9][a-z0-9_-]{0,49}$/

export const AgentToolPolicyInputSchema = z.object({
  allowedIntegrations: z.array(z.string().regex(INTEGRATION_ID)).max(50).nullable(),
  mcpEnabled: z.boolean(),
  proposalsEnabled: z.boolean(),
  maxToolCalls: z.number().int().min(1).max(100).nullable(),
  maxIterations: z.number().int().min(1).max(20).nullable(),
  allowedResources: AllowedResourcesSchema,
}).strict()

const COLUMNS = 'tool_allowed_integrations,tool_mcp_enabled,tool_proposals_enabled,tool_max_calls,tool_max_iterations,tool_allowed_resources'

export async function loadAgentToolPolicy(orgId: string): Promise<AgentToolPolicy> {
  const { data, error } = await supabaseAdmin.from(TABLES.ai_agent_settings).select(COLUMNS).eq('org_id', orgId).maybeSingle()
  if (error) {
    logger.error({ orgId, error }, 'Agent tool policy lookup failed')
    throw new AgentToolPolicyUnavailableError()
  }
  const row = data as Record<string, unknown> | null
  if (!row) return { ...DEFAULT_AGENT_TOOL_POLICY }
  const allowed = row.tool_allowed_integrations
  const intOrNull = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : null)
  return {
    // A value that is present but not an array is treated as "none allowed", never as "any".
    allowedIntegrations: allowed === null || allowed === undefined ? null : Array.isArray(allowed) ? allowed.filter((v): v is string => typeof v === 'string') : [],
    // Only an explicit false switches these off; anything else keeps today's behaviour.
    mcpEnabled: row.tool_mcp_enabled !== false,
    proposalsEnabled: row.tool_proposals_enabled !== false,
    maxToolCalls: intOrNull(row.tool_max_calls),
    maxIterations: intOrNull(row.tool_max_iterations),
    allowedResources: readResources(row.tool_allowed_resources, orgId),
  }
}

function readResources(value: unknown, orgId: string): AllowedResources {
  try { return parseStoredResources(value) } catch {
    logger.error({ orgId }, 'Agent tool policy resource scopes are malformed')
    throw new AgentToolPolicyUnavailableError()
  }
}

export async function saveAgentToolPolicy(orgId: string, userId: string, policy: AgentToolPolicy): Promise<void> {
  const { error } = await supabaseAdmin.from(TABLES.ai_agent_settings).upsert({
    org_id: orgId, updated_by: userId,
    tool_allowed_integrations: policy.allowedIntegrations === null ? null : [...new Set(policy.allowedIntegrations)],
    tool_mcp_enabled: policy.mcpEnabled, tool_proposals_enabled: policy.proposalsEnabled,
    tool_max_calls: policy.maxToolCalls, tool_max_iterations: policy.maxIterations,
    tool_allowed_resources: policy.allowedResources,
  }, { onConflict: 'org_id' })
  if (error) {
    logger.error({ orgId, error }, 'Agent tool policy save failed')
    throw new Error('Failed to save agent tool policy')
  }
}

export function integrationAllowed(policy: AgentToolPolicy, integrationId: string): boolean {
  return policy.allowedIntegrations === null || policy.allowedIntegrations.includes(integrationId)
}

export const TOOL_CALL_LIMIT_MESSAGE = 'The tool call limit for this run was reached'

/**
 * Wrap tools so that all of them together may run at most `max` times. The counter is shared, so every
 * agent that is lent a wrapped tool draws from the same allowance. The slot is taken BEFORE the tool
 * runs, so a failing or slow tool still counts and concurrent calls cannot overshoot. Returns the
 * originals untouched when there is no limit. `wrapped` maps each original to its wrapper.
 */
export function limitToolCalls(tools: ToolDef[], max: number | null): { tools: ToolDef[]; wrapped: Map<ToolDef, ToolDef> } {
  const wrapped = new Map<ToolDef, ToolDef>()
  if (max === null) {
    for (const tool of tools) wrapped.set(tool, tool)
    return { tools, wrapped }
  }
  let used = 0
  for (const tool of tools) {
    wrapped.set(tool, {
      ...tool,
      execute: async (args) => {
        if (used >= max) throw new Error(TOOL_CALL_LIMIT_MESSAGE)
        used += 1
        return tool.execute(args)
      },
    })
  }
  return { tools: tools.map((tool) => wrapped.get(tool)!), wrapped }
}
