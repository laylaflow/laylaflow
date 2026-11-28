import crypto from 'node:crypto'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { getOrgProjectIds } from '@/lib/api-handler'
import { canRead, MEMORY_LIMITS, scopeKey, type MemoryActor } from '@/services/agent-memory'
import { SupabaseMemoryStore } from '@/services/agent-memory-supabase-store'
import type { MemoryRecord } from '@/services/agent-memory'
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
      | 'AGENT_RESUME_MEMORY_SNAPSHOT_UNSAFE'
      | 'AGENT_RESUME_MEMORY_REVOKED'
      | 'AGENT_RESUME_MEMORY_CHANGED'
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
  /** Current, authorized memory data for this worker only; never serialized. */
  memoryContext: Record<string, unknown> | null
}

/**
 * Pure validation boundary for durable memory restoration. Records are loaded
 * by exact org/id before this function; every row is still checked against the
 * current actor, status, expiry, identity and immutable submission fingerprint.
 */
export function buildDurableMemoryContext(input: {
  memoryIds?: string[]
  memoryContentHash?: string
  actor: MemoryActor
  records: Array<MemoryRecord | null>
  now?: number
}): Record<string, unknown> | null {
  const { memoryIds, memoryContentHash, actor, records } = input
  if (!Array.isArray(memoryIds) || memoryIds.length > MEMORY_LIMITS.maxRetrieveLimit ||
      new Set(memoryIds).size !== memoryIds.length ||
      typeof memoryContentHash !== 'string' || !/^[a-f0-9]{64}$/.test(memoryContentHash) ||
      records.length !== memoryIds.length) {
    throw new AgentResumeAuthorizationError('AGENT_RESUME_MEMORY_SNAPSHOT_UNSAFE')
  }
  const now = input.now ?? Date.now()
  if (!Number.isSafeInteger(now) || now < 0) throw new AgentResumeAuthorizationError('AGENT_RESUME_AUTHORIZATION_UNAVAILABLE')
  const valid = records.every((record, index) => {
    if (!record || record.id !== memoryIds[index] || record.orgId !== actor.orgId ||
        record.status !== 'active' || typeof record.content !== 'string' ||
        record.content.length > MEMORY_LIMITS.maxContentChars || !canRead(actor, record)) return false
    if (record.expiresAt !== null) {
      const expiresAt = Date.parse(record.expiresAt)
      if (!Number.isFinite(expiresAt) || expiresAt <= now) return false
    }
    return true
  })
  if (!valid) throw new AgentResumeAuthorizationError('AGENT_RESUME_MEMORY_REVOKED')
  const retrievedMemory = (records as MemoryRecord[]).map(record => ({
    id: record.id,
    scope: scopeKey(record.scope),
    kind: record.kind,
    content: record.content as string,
    source: record.source,
    saved_at: record.createdAt,
  }))
  const totalMemoryChars = retrievedMemory.reduce((total, entry) => total + entry.content.length, 0)
  if (totalMemoryChars > MEMORY_LIMITS.maxRetrieveChars) {
    throw new AgentResumeAuthorizationError('AGENT_RESUME_MEMORY_SNAPSHOT_UNSAFE')
  }
  const actualHash = crypto.createHash('sha256').update(JSON.stringify(retrievedMemory)).digest('hex')
  if (actualHash !== memoryContentHash) throw new AgentResumeAuthorizationError('AGENT_RESUME_MEMORY_CHANGED')
  return retrievedMemory.length > 0 ? { retrieved_memory: retrievedMemory } : null
}

/**
 * Revalidates every durable reference against live tenant state before any
 * resumed provider or tool call. Returns identifiers plus memory context held
 * only in worker memory; credential decryption and tool construction remain
 * separate server-only operations.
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

    // Memory content is deliberately not stored in durable snapshots. Reload
    // the exact approved rows and validate them under the current actor.
    let memoryContext: Record<string, unknown> | null = null
    if (snapshot.useMemory) {
      const actor: MemoryActor = {
        orgId: snapshot.orgId,
        userId: snapshot.userId,
        role: role === 'owner' || role === 'admin' ? role : 'member',
        accessibleProjectIds: await getOrgProjectIds(snapshot.orgId),
      }
      const memoryStore = new SupabaseMemoryStore()
      const memoryIds = snapshot.memoryIds
      const records = Array.isArray(memoryIds)
        ? await Promise.all(memoryIds.map(id => memoryStore.get(snapshot.orgId, id)))
        : []
      memoryContext = buildDurableMemoryContext({
        memoryIds,
        memoryContentHash: snapshot.memoryContentHash,
        actor,
        records,
      })
    }

    const estimatedInputTokens = Math.max(1, Math.ceil((snapshot.messages.reduce((sum, message) => sum + message.content.length, 0) + (memoryContext ? JSON.stringify(memoryContext).length : 0)) / 4))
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
      memoryContext,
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
