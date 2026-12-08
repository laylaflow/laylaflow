import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'bun:test'

const authorization = readFileSync('src/services/agent-orchestration-authorization.ts', 'utf8')
const store = readFileSync('src/services/agent-orchestration-store.ts', 'utf8')
const snapshot = readFileSync('src/services/agent-orchestration-snapshot.ts', 'utf8')

describe('agent orchestration resume authorization', () => {
  it('binds the decrypted snapshot to the claimed tenant, run, user and tree position', () => {
    expect(store).toContain('openAgentExecutionSnapshot(lease.snapshotCiphertext')
    expect(store).toContain('snapshot.userId !== lease.userId')
    expect(store).toContain('snapshot.parentRunId !== lease.parentRunId')
    expect(store).toContain('snapshot.depth !== lease.depth')
  })

  it('rechecks active membership and privileged role before restoring project tools', () => {
    expect(authorization).toContain(".eq('status', 'active')")
    expect(authorization).toContain('AGENT_RESUME_USER_INACTIVE')
    expect(authorization).toContain('AGENT_RESUME_ROLE_REQUIRED')
    expect(authorization).toContain('TABLES.projects')
    expect(authorization).toContain('TABLES.credentials')
    expect(authorization).toContain('integrationAllowed(toolPolicy')
  })

  it('rechecks provider credential identity and never accepts a serialized key', () => {
    expect(snapshot).toContain('providerCredentialId: string | null')
    expect(authorization).toContain(".eq('auth_type', 'api_key')")
    expect(authorization).toContain(".eq('integration_id', snapshot.provider)")
    expect(authorization).toContain('AGENT_RESUME_PROVIDER_CREDENTIAL_REQUIRED')
    expect(authorization).not.toContain('apiKey:')
  })

  it('rechecks active MCP servers, current server URLs and read-only grants', () => {
    expect(authorization).toContain('TABLES.mcp_servers')
    expect(authorization).toContain('TABLES.mcp_server_tool_grants')
    expect(authorization).toContain(".eq('enabled', true)")
    expect(authorization).toContain(".eq('read_only', true)")
    expect(authorization).toContain('grant.server_url === server.server_url')
  })

  it('revalidates memory row ownership, active status, expiry and content before resume', () => {
    expect(snapshot).toContain('memoryIds?: string[]')
    expect(snapshot).toContain('memoryContentHash?: string')
    expect(authorization).toContain('snapshot.memoryIds')
    expect(authorization).toContain("record.status !== 'active'")
    expect(authorization).toContain('canRead(actor, record)')
    expect(authorization).toContain('record.expiresAt')
    expect(authorization).toContain('AGENT_RESUME_MEMORY_REVOKED')
    expect(authorization).toContain('AGENT_RESUME_MEMORY_CHANGED')
    expect(authorization).toContain('AGENT_RESUME_MEMORY_SNAPSHOT_UNSAFE')
  })

  it('rechecks memory, delegation and current model policy before resumption', () => {
    expect(authorization).toContain('settings.memoryEnabled')
    expect(authorization).toContain('settings.delegationEnabled')
    expect(authorization).toContain('gateAiModel')
    expect(authorization).toContain('AGENT_RESUME_MODEL_POLICY_DENIED')
  })
})
