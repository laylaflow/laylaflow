import { supabaseAdmin, TABLES } from '@/lib/db'
import { gateAiModel } from '@/services/ai-model-gate'
import { loadAgentSettings, AgentSettingsUnavailableError } from '@/services/agent-settings'
import { loadAgentToolPolicy, AgentToolPolicyUnavailableError, integrationAllowed } from '@/services/agent-tool-policy'
import type { AgentExecutionSnapshotV1 } from '@/services/agent-orchestration-snapshot'
import { openAgentOrchestrationLeaseSnapshot, type AgentOrchestrationLease } from '@/services/agent-orchestration-store'

export class AgentResumeAuthorizationError extends Error {
  constructor(
    public readonly code:
      | 'AGENT_RESUME_USER_INACTIVE'
      | 'AGENT_RESUME_ROLE_REQUIRED'
      | 'AGENT_RESUME_PROJECT_UNAVAILABLE'
      | 'AGENT_RESUME_CREDENTIAL_REVOKED'
      | 'AGENT_RESUME_PROVIDER_CREDENTIAL_REQUIRED'
      | 'AGENT_RESUME_MCP_SERVER_REVOKED'
      | 'AGENT_RESUME_MCP_GRANT_REVOKED'
      | 'AGENT_RESUME_MEMORY_DISABLED'
      | 'AGENT_RESUME_DELEGATION_DISABLED'
      | 'AGENT_RESUME_TOOL_POLICY_DENIED'
      | 'AGENT_RESUME_MODEL_POLICY_DENIED'
      | 'AGENT_RESUME_AUTHORIZATION_UNAVAILABLE',
  ) {
    super(code)
    this.name = 'AgentResumeAuthorizationError'
  }
}

export type AgentResumeAuthorization = {
  role: string
  providerCredentialId: string | null
  projectId: string | null
  credentialIds: string[]
  mcpServerIds: string[]
}

/**
 * Revalidates every durable reference against live tenant state before any
 * resumed provider or tool call. This returns identifiers only; credential
 * decryption and tool construction remain separate server-only operations.
 */
export async function revalidateAgentResumeAuthorization(
  snapshot: AgentExecutionSnapshotV1,
): Promise<AgentResumeAuthorization> {
  try {
    const { data: membership, error: membershipError } = await supabaseAdmin
      .from(TABLES.organization_members)
      .select('role,status')
      .eq('org_id', snapshot.orgId)
      .eq('user_id', snapshot.userId)
      .eq('status', 'active')
      .maybeSingle()
    if (membershipError) throw new AgentResumeAuthorizationError('AGENT_RESUME_AUTHORIZATION_UNAVAILABLE')
    if (!membership) throw new AgentResumeAuthorizationError('AGENT_RESUME_USER_INACTIVE')
    const role = String(membership.role || 'member')
    const hasPrivilegedRole = role === 'owner' || role === 'admin'

    if ((snapshot.projectId || snapshot.credentialIds.length || snapshot.mcpServerIds.length) && !hasPrivilegedRole) {
      throw new AgentResumeAuthorizationError('AGENT_RESUME_ROLE_REQUIRED')
    }

    if (snapshot.projectId) {
      const { data: project, error } = await supabaseAdmin.from(TABLES.projects)
        .select('id').eq('id', snapshot.projectId).eq('org_id', snapshot.orgId).maybeSingle()
      if (error) throw new AgentResumeAuthorizationError('AGENT_RESUME_AUTHORIZATION_UNAVAILABLE')
      if (!project) throw new AgentResumeAuthorizationError('AGENT_RESUME_PROJECT_UNAVAILABLE')
    }

    const toolPolicy = await loadAgentToolPolicy(snapshot.orgId)
    if (snapshot.credentialIds.length > 0) {
      if (!snapshot.projectId) throw new AgentResumeAuthorizationError('AGENT_RESUME_PROJECT_UNAVAILABLE')
      const { data: credentials, error } = await supabaseAdmin.from(TABLES.credentials)
        .select('id,project_id,integration_id,is_valid')
        .eq('project_id', snapshot.projectId)
        .in('id', snapshot.credentialIds)
      if (error) throw new AgentResumeAuthorizationError('AGENT_RESUME_AUTHORIZATION_UNAVAILABLE')
      const byId = new Map((credentials || []).map((row) => [String(row.id), row]))
      if (byId.size !== snapshot.credentialIds.length) throw new AgentResumeAuthorizationError('AGENT_RESUME_CREDENTIAL_REVOKED')
      for (const id of snapshot.credentialIds) {
        const credential = byId.get(id)
        if (!credential || credential.is_valid !== true) throw new AgentResumeAuthorizationError('AGENT_RESUME_CREDENTIAL_REVOKED')
        if (!integrationAllowed(toolPolicy, String(credential.integration_id))) {
          throw new AgentResumeAuthorizationError('AGENT_RESUME_TOOL_POLICY_DENIED')
        }
      }
    }

    if (snapshot.provider === 'local') {
      if (!process.env.LOCAL_LLM_BASE_URL) throw new AgentResumeAuthorizationError('AGENT_RESUME_PROVIDER_CREDENTIAL_REQUIRED')
      if (snapshot.providerCredentialId !== null) throw new AgentResumeAuthorizationError('AGENT_RESUME_PROVIDER_CREDENTIAL_REQUIRED')
    } else {
      if (!snapshot.providerCredentialId) throw new AgentResumeAuthorizationError('AGENT_RESUME_PROVIDER_CREDENTIAL_REQUIRED')
      const { data: providerCredential, error } = await supabaseAdmin.from(TABLES.credentials)
        .select('id,integration_id,auth_type,is_valid,projects!inner(org_id)')
        .eq('id', snapshot.providerCredentialId)
        .eq('auth_type', 'api_key')
        .eq('is_valid', true)
        .eq('integration_id', snapshot.provider)
        .eq('projects.org_id', snapshot.orgId)
        .maybeSingle()
      if (error) throw new AgentResumeAuthorizationError('AGENT_RESUME_AUTHORIZATION_UNAVAILABLE')
      if (!providerCredential) throw new AgentResumeAuthorizationError('AGENT_RESUME_PROVIDER_CREDENTIAL_REQUIRED')
    }

    if (snapshot.mcpServerIds.length > 0) {
      if (!toolPolicy.mcpEnabled) throw new AgentResumeAuthorizationError('AGENT_RESUME_TOOL_POLICY_DENIED')
      const { data: servers, error: serverError } = await supabaseAdmin.from(TABLES.mcp_servers)
        .select('id,server_url,status')
        .eq('org_id', snapshot.orgId)
        .in('id', snapshot.mcpServerIds)
      if (serverError) throw new AgentResumeAuthorizationError('AGENT_RESUME_AUTHORIZATION_UNAVAILABLE')
      const serverById = new Map((servers || []).map((server) => [String(server.id), server]))
      if (serverById.size !== snapshot.mcpServerIds.length ||
          [...serverById.values()].some((server) => server.status !== 'active')) {
        throw new AgentResumeAuthorizationError('AGENT_RESUME_MCP_SERVER_REVOKED')
      }
      const { data: grants, error: grantError } = await supabaseAdmin.from(TABLES.mcp_server_tool_grants)
        .select('server_id,server_url,enabled,read_only')
        .eq('org_id', snapshot.orgId)
        .in('server_id', snapshot.mcpServerIds)
        .eq('enabled', true)
        .eq('read_only', true)
        .limit(500)
      if (grantError) throw new AgentResumeAuthorizationError('AGENT_RESUME_AUTHORIZATION_UNAVAILABLE')
      const validServers = new Set((grants || []).filter((grant) => {
        const server = serverById.get(String(grant.server_id))
        return Boolean(server && grant.server_url === server.server_url)
      }).map((grant) => String(grant.server_id)))
      if (snapshot.mcpServerIds.some((id) => !validServers.has(id))) {
        throw new AgentResumeAuthorizationError('AGENT_RESUME_MCP_GRANT_REVOKED')
      }
    }

    const settings = await loadAgentSettings(snapshot.orgId)
    if (snapshot.useMemory && !settings.memoryEnabled) throw new AgentResumeAuthorizationError('AGENT_RESUME_MEMORY_DISABLED')
    if (snapshot.delegation && !settings.delegationEnabled) throw new AgentResumeAuthorizationError('AGENT_RESUME_DELEGATION_DISABLED')

    const estimatedInputTokens = Math.max(1, Math.ceil(snapshot.messages.reduce((sum, message) => sum + message.content.length, 0) / 4))
    const modelGate = await gateAiModel({
      orgId: snapshot.orgId,
      provider: snapshot.provider,
      model: snapshot.model,
      estimatedInputTokens,
      maxOutputTokens: snapshot.maxTokens,
      task: 'agent',
    })
    if (!modelGate.ok) throw new AgentResumeAuthorizationError('AGENT_RESUME_MODEL_POLICY_DENIED')

    return {
      role,
      providerCredentialId: snapshot.providerCredentialId,
      projectId: snapshot.projectId,
      credentialIds: [...snapshot.credentialIds],
      mcpServerIds: [...snapshot.mcpServerIds],
    }
  } catch (error) {
    if (error instanceof AgentResumeAuthorizationError) throw error
    if (error instanceof AgentSettingsUnavailableError || error instanceof AgentToolPolicyUnavailableError) {
      throw new AgentResumeAuthorizationError('AGENT_RESUME_AUTHORIZATION_UNAVAILABLE')
    }
    throw new AgentResumeAuthorizationError('AGENT_RESUME_AUTHORIZATION_UNAVAILABLE')
  }
}


/** The only supported resume preflight: decrypt the fenced lease, then revalidate live authorization. */
export async function prepareAgentOrchestrationLeaseForResume(lease: AgentOrchestrationLease): Promise<{
  snapshot: AgentExecutionSnapshotV1
  authorization: AgentResumeAuthorization
}> {
  const snapshot = openAgentOrchestrationLeaseSnapshot(lease)
  const authorization = await revalidateAgentResumeAuthorization(snapshot)
  return { snapshot, authorization }
}
