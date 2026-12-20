import { redactSensitive } from '@/lib/redaction'
import type { ToolDef } from '@/services/ai-orchestrator'
import { McpToolError, type McpToolContext, type McpToolDefinition } from '@/services/mcp-protocol'

/**
 * LayPilot capability registry.
 *
 * LayPilot and the MCP server read the workspace through the SAME tool implementations (the ones behind
 * LAYLAFLOW_MCP_TOOLS), so a fix or a new limit in one place applies to both and the two cannot drift apart.
 *
 * Nothing is exposed by default. A tool reaches LayPilot only when it is named in READ_CAPABILITIES below, and
 * every MCP tool must appear in exactly one of the two lists: a test fails when a new MCP tool is added without a
 * decision, so "can the in-app assistant do this?" is always answered on purpose, in a code review.
 *
 * The tools run as the signed-in person: same organization, no API token, and only read scopes. Anything that
 * writes, runs, cancels, retries, publishes, or reaches another service stays out; LayPilot acts only through
 * its confirmation cards.
 */

/** Read scopes LayPilot may use. A write or execute scope here would be a bug, and a test checks it. */
export const LAYPILOT_READ_SCOPES = ['workflows:read', 'executions:read'] as const

export interface ReadCapability {
  /** Needs an organization owner or admin (the people who can already see this in the app). */
  builderOnly?: boolean
}

export const READ_CAPABILITIES: Readonly<Record<string, ReadCapability>> = {
  get_execution: {},
  list_executions: {},
  get_workflow: {},
  list_workflow_versions: {},
  diff_workflow_versions: {},
  describe_building_blocks: {},
  list_templates: {},
  get_template: {},
  validate_workflow: {},
  get_workflow_triggers: {},
  list_data_stores: {},
  get_data_store: {},
  list_variables: {},
  list_files: {},
  get_git_sync_status: { builderOnly: true },
  list_credentials: { builderOnly: true },
}

/** Every other MCP tool, with the reason. Adding a tool to the MCP server means adding it to one of these two lists. */
export const EXCLUDED_CAPABILITIES: Readonly<Record<string, string>> = {
  list_workflows: 'LayPilot has its own list_workflows that also reports published state.',
  run_workflow: 'Runs go through the confirmation card (propose_run_workflow).',
  get_run_request: 'Part of the token-based run approval flow.',
  cancel_execution: 'Changes a run. Not offered to LayPilot.',
  retry_execution: 'Starts a run. Not offered to LayPilot.',
  create_workflow: 'Writes. Building goes through the canvas.',
  update_workflow: 'Writes. Edits go through propose_edit_workflow and the canvas.',
  publish_workflow: 'Publishing is always a human action.',
  rollback_workflow: 'Writes. Not offered to LayPilot.',
  test_node: 'Runs a step. Not offered to LayPilot.',
  test_workflow: 'Runs a workflow. Not offered to LayPilot.',
  create_data_store: 'Writes. Not offered to LayPilot.',
  set_variable: 'Writes. Not offered to LayPilot.',
  get_token_usage: 'Reports on one API token; LayPilot does not use one.',
  preview_git_import: 'Calls GitHub. Not offered to LayPilot.',
  export_to_git: 'Writes to GitHub. Not offered to LayPilot.',
  import_from_git: 'Writes workflows from GitHub. Not offered to LayPilot.',
}

const MAX_TOOL_RESULT_CHARS = 6_000

export interface CapabilityContext {
  orgId: string
  userId: string
  /** Role of the person in the organization, or null when it cannot be known (builder-only tools then refuse). */
  memberRole?: (orgId: string, userId: string) => Promise<string | null>
}

/** The MCP tools LayPilot may read through, in the order they are listed. Unknown allowlist names are ignored here and caught by tests. */
export function selectReadTools(source: readonly McpToolDefinition[]): McpToolDefinition[] {
  return source.filter(tool => Object.prototype.hasOwnProperty.call(READ_CAPABILITIES, tool.name))
}

export function createCapabilityTools(ctx: CapabilityContext, source: readonly McpToolDefinition[], reserved: ReadonlySet<string> = new Set()): ToolDef[] {
  const toolCtx: McpToolContext = {
    orgId: ctx.orgId,
    userId: ctx.userId,
    // No API token is involved. This id only labels the caller in any audit line a shared tool writes.
    apiTokenId: 'layPilot-session',
    scopes: LAYPILOT_READ_SCOPES,
  }
  return selectReadTools(source)
    .filter(tool => !reserved.has(tool.name))
    // Defence in depth: a tool needing any scope LayPilot does not hold is never offered, whatever the allowlist says.
    .filter(tool => tool.requiredScopes.every(scope => (LAYPILOT_READ_SCOPES as readonly string[]).includes(scope) || scope === 'credentials:read'))
    .map(tool => {
      const rule = READ_CAPABILITIES[tool.name]
      return {
        name: tool.name,
        description: `${tool.description}${rule.builderOnly ? ' Owners and admins only.' : ''}`.slice(0, 900),
        parameters: tool.inputSchema,
        async execute(args: Record<string, unknown>): Promise<string> {
          if (rule.builderOnly) {
            let role: string | null = null
            try { role = ctx.memberRole ? await ctx.memberRole(ctx.orgId, ctx.userId) : null } catch { role = null }
            if (role !== 'owner' && role !== 'admin') return 'Only an organization owner or admin can see this.'
          }
          const scopes = rule.builderOnly ? [...LAYPILOT_READ_SCOPES, 'credentials:read'] : [...LAYPILOT_READ_SCOPES]
          try {
            const result = await tool.run(args, { ...toolCtx, scopes })
            const text = JSON.stringify(redactSensitive(result.data)) ?? 'null'
            return text.length > MAX_TOOL_RESULT_CHARS ? `${text.slice(0, MAX_TOOL_RESULT_CHARS)}…(truncated)` : text
          } catch (error) {
            if (error instanceof McpToolError) return error.message.slice(0, 500)
            return 'That could not be read right now.'
          }
        },
      } satisfies ToolDef
    })
}
