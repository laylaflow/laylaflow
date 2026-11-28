import { getMcpAccessToken, defaultOAuthConnectionDeps } from './mcp-oauth-connection'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { UnsafeUrlError } from '@/lib/url-safety'
import { decryptCredentialAsync } from './credential-vault'
import { checkRateLimit } from './rate-limiter'
import { callRemoteTool, McpClientError, type McpServerTarget, type RemoteToolCallResult } from './mcp-client'
import { decideRemoteToolCall, hashMcpArguments, normalizeMcpToolArguments, type McpToolGrantRow } from './mcp-server-registry'
import type { NodeExecutor, NodeExecutorInput, NodeExecutorOutput } from './node-executor-registry'

/**
 * Workflow node `mcp_tool`: call one tool on an MCP server registered by the organization.
 *
 * Node data: { serverId, operation (the tool name), arguments (JSON object, templates allowed) }.
 *
 * Rules, all fail closed and re-checked on every run:
 *  - the server must belong to the run's organization and be active;
 *  - an owner/admin must have enabled the tool for the server's current URL;
 *  - a tool the admin classified read-only runs directly;
 *  - any other enabled tool runs only if a Human Approval step directly upstream of this node
 *    was APPROVED for this same execution (verified in human_approvals, not from node output,
 *    which another node could fake) AND the reviewer was shown exactly the arguments about to be
 *    sent: the approval records a hash of this node's final arguments, which must match. The run
 *    is paused by that existing approval step;
 *  - never auto-retried; a failure that may have reached a write tool is PROVIDER_OUTCOME_UNKNOWN.
 * Output text is untrusted remote content and is marked as such.
 */

export interface McpServerRow {
  id: string
  org_id: string
  name?: string
  key?: string
  server_url: string
  auth_type: 'none' | 'bearer_token' | 'api_key' | 'oauth'
  auth_header_name: string | null
  encrypted_auth: string | null
  status: string
}

export interface McpWorkflowDeps {
  loadServer(orgId: string, serverId: string): Promise<McpServerRow | null>
  loadGrant(orgId: string, serverId: string, toolName: string): Promise<McpToolGrantRow | null>
  /**
   * Approved Human Approval steps for this execution among the given direct predecessors. Each entry
   * is the SHA-256 of the arguments the reviewer was shown for this node, or null when the approval
   * recorded none (for example one created before argument review existed).
   */
  approvedGates(orgId: string, executionId: string, upstreamNodeIds: string[], nodeId: string): Promise<Array<string | null>>
  readSecret(encrypted: string): Promise<string | null>
  /** A fresh access token for an OAuth server, renewed if needed. Throws a message-safe error when the sign-in is not active. */
  readOAuthToken?(orgId: string, server: McpServerRow): Promise<string>
  call(target: McpServerTarget, toolName: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<RemoteToolCallResult>
  allowRate(orgId: string): Promise<boolean>
}

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/

function fail(message: string, code: string, started: number): NodeExecutorOutput {
  return { output: {}, error: { message, code, retryable: false }, durationMs: Date.now() - started }
}

export function createMcpToolExecutor(deps: McpWorkflowDeps): NodeExecutor {
  return {
    type: 'mcp_tool',
    async execute(input: NodeExecutorInput): Promise<NodeExecutorOutput> {
      const started = Date.now()
      const { node, orgId, executionId, incoming = [], signal } = input
      const serverId = typeof node.data.serverId === 'string' ? node.data.serverId : ''
      const toolName = typeof node.data.operation === 'string' ? node.data.operation : ''
      if (!orgId) return fail('MCP tool nodes need an organization context', 'MCP_CONFIG', started)
      if (!serverId || serverId.length > 100 || !TOOL_NAME.test(toolName)) return fail('Choose an MCP server and a tool', 'MCP_CONFIG', started)
      const args = normalizeMcpToolArguments(node.data.arguments)
      if (!args) return fail('Arguments must be a JSON object of at most 100 KB', 'MCP_CONFIG', started)

      if (!(await deps.allowRate(orgId))) return fail('Too many MCP tool calls from workflows. Try again shortly.', 'MCP_RATE_LIMITED', started)

      const server = await deps.loadServer(orgId, serverId)
      if (!server) return fail('MCP server not found in this organization', 'MCP_SERVER_NOT_FOUND', started)
      const grant = await deps.loadGrant(orgId, serverId, toolName)
      const decision = decideRemoteToolCall(server.status, server.server_url, grant)
      if (decision.allow === false) {
        return fail(decision.message, decision.status === 409 ? 'MCP_SERVER_DISABLED' : 'MCP_TOOL_NOT_ENABLED', started)
      }
      const needsApproval = decision.allow === 'approval'
      if (needsApproval) {
        const upstream = incoming.map((item) => item.nodeId)
        const gates = executionId && upstream.length > 0 ? await deps.approvedGates(orgId, executionId, upstream, node.id) : []
        if (gates.length === 0) {
          return fail('This tool can change data. Put a Human Approval step directly before this node and approve it to run the tool.', 'MCP_APPROVAL_REQUIRED', started)
        }
        const wanted = hashMcpArguments(args)
        if (!gates.includes(wanted)) {
          return gates.some((hash) => hash !== null)
            ? fail('The arguments changed after they were approved. Nothing was sent. Run the workflow again to review the new arguments.', 'MCP_ARGUMENTS_CHANGED', started)
            : fail('This approval did not include the arguments for review. Run the workflow again so the reviewer can see them.', 'MCP_APPROVAL_REQUIRED', started)
        }
      }

      let secret: string | null = null
      if (server.auth_type === 'oauth') {
        if (!deps.readOAuthToken) return fail('OAuth sign-in is not available for this server.', 'MCP_AUTH_FAILED', started)
        try { secret = await deps.readOAuthToken(orgId, server) }
        catch (error) { return fail(error instanceof McpClientError ? error.message : 'The OAuth sign-in for this MCP server could not be used. An owner or admin must reconnect it in MCP Servers.', 'MCP_AUTH_FAILED', started) }
      } else if (server.auth_type !== 'none') {
        try { secret = server.encrypted_auth ? await deps.readSecret(server.encrypted_auth) : null } catch { secret = null }
        if (!secret) return fail('The stored credential for this MCP server could not be read. Re-enter it in MCP Servers.', 'MCP_CREDENTIAL_UNREADABLE', started)
      }

      try {
        const result = await deps.call({ url: server.server_url, authType: server.auth_type === 'oauth' ? 'bearer_token' : server.auth_type, authHeaderName: server.auth_header_name, secret }, toolName, args, signal)
        if (result.isError) {
          return fail(`The MCP tool reported an error: ${result.text.slice(0, 300)}`, 'MCP_TOOL_ERROR', started)
        }
        return {
          output: { serverId, toolName, text: result.text, truncated: result.truncated, untrusted: true },
          durationMs: Date.now() - started,
        }
      } catch (error) {
        const message = error instanceof McpClientError || error instanceof UnsafeUrlError ? error.message : 'Could not call the MCP server'
        // Definitive refusals before anything could run are plain failures. For a tool that can change
        // data, any other failure may have happened after the server acted, so the outcome is unknown.
        const definitive = error instanceof UnsafeUrlError || (error instanceof McpClientError && error.kind === 'auth')
        if (needsApproval && !definitive) {
          return fail(`${message}. The tool may have run; check the remote system before running it again.`, 'PROVIDER_OUTCOME_UNKNOWN', started)
        }
        return fail(message, error instanceof McpClientError && error.kind === 'auth' ? 'MCP_AUTH_FAILED' : 'MCP_CALL_FAILED', started)
      }
    },
  }
}

/** Shared, organization-scoped lookups used by both the workflow node and agent tools. */
export async function loadMcpServer(orgId: string, serverId: string): Promise<McpServerRow | null> {
  const { data } = await supabaseAdmin.from(TABLES.mcp_servers)
    .select('id,org_id,name,key,server_url,auth_type,auth_header_name,encrypted_auth,status').eq('id', serverId).eq('org_id', orgId).maybeSingle()
  return (data as McpServerRow | null) ?? null
}

export async function loadMcpGrant(orgId: string, serverId: string, toolName: string): Promise<McpToolGrantRow | null> {
  const { data } = await supabaseAdmin.from(TABLES.mcp_server_tool_grants)
    .select('enabled,read_only,server_url,agent_may_propose').eq('server_id', serverId).eq('org_id', orgId).eq('tool_name', toolName).maybeSingle()
  return (data as McpToolGrantRow | null) ?? null
}

export async function readMcpSecret(encrypted: string): Promise<string | null> {
  const decrypted = await decryptCredentialAsync(encrypted)
  return typeof decrypted.secret === 'string' ? decrypted.secret : null
}

export const mcpToolExecutor = createMcpToolExecutor({
  loadServer: loadMcpServer,
  loadGrant: loadMcpGrant,
  async approvedGates(orgId, executionId, upstreamNodeIds, nodeId) {
    const { data, error } = await supabaseAdmin.from(TABLES.human_approvals).select('request_data')
      .eq('org_id', orgId).eq('execution_id', executionId).eq('status', 'approved').in('node_id', upstreamNodeIds).limit(10)
    if (error || !Array.isArray(data)) return []
    return data.map((row) => {
      const actions = (row as { request_data?: { downstreamActions?: unknown } }).request_data?.downstreamActions
      const entry = Array.isArray(actions) ? actions.find((a) => a && typeof a === 'object' && (a as { nodeId?: unknown }).nodeId === nodeId) as { argumentsSha256?: unknown } | undefined : undefined
      return typeof entry?.argumentsSha256 === 'string' && /^[a-f0-9]{64}$/.test(entry.argumentsSha256) ? entry.argumentsSha256 : null
    })
  },
  readSecret: readMcpSecret,
  async readOAuthToken(orgId, server) { return getMcpAccessToken(orgId, { id: server.id, server_url: server.server_url }, defaultOAuthConnectionDeps()) },
  call: (target, toolName, args, signal) => callRemoteTool(target, toolName, args, { signal }),
  async allowRate(orgId) {
    const rate = await checkRateLimit(`mcp-wf:${orgId}`, 60, 60_000)
    return rate.allowed
  },
})
