import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import {
  AgentSnapshotError,
  openAgentExecutionSnapshot,
  sealAgentExecutionSnapshot,
  type AgentExecutionSnapshotV1,
} from '@/services/agent-orchestration-snapshot'

const snapshot = (): AgentExecutionSnapshotV1 => ({
  version: 1,
  runId: 'run-root-1',
  orgId: 'org-1',
  userId: 'user-1',
  rootRunId: 'run-root-1',
  parentRunId: null,
  depth: 0,
  provider: 'openai',
  providerCredentialId: null,
  projectId: null,
  credentialIds: [],
  mcpServerIds: [],
  useMemory: false,
  delegation: false,
  model: 'gpt-4o-mini',
  temperature: 0.2,
  maxTokens: 1024,
  maxIterations: 4,
  messages: [
    { role: 'system', content: 'Be safe.' },
    { role: 'user', content: 'Summarize the approved records.' },
  ],
  completedToolCallIds: [],
  createdAt: '2026-11-20T00:00:00.000Z',
  updatedAt: '2026-11-20T00:00:00.000Z',
})

// This file deliberately unsets CREDENTIAL_ENCRYPTION_KEY for its own
// assertions. Restore the process-wide value afterwards — bun test shares one
// process across files, and deleting it here poisons every later file (the
// integration AI operations suite encrypts credentials through the vault).
const PREVIOUS_CREDENTIAL_KEY = process.env.CREDENTIAL_ENCRYPTION_KEY
beforeEach(() => { process.env.DATA_ENCRYPTION_KEY = 'a'.repeat(64); delete process.env.CREDENTIAL_ENCRYPTION_KEY })
afterEach(() => {
  delete process.env.DATA_ENCRYPTION_KEY
  if (PREVIOUS_CREDENTIAL_KEY === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY
  else process.env.CREDENTIAL_ENCRYPTION_KEY = PREVIOUS_CREDENTIAL_KEY
})

describe('encrypted durable agent execution snapshots', () => {
  it('round-trips a versioned snapshot and never stores its content as plaintext', () => {
    const value = snapshot()
    const ciphertext = sealAgentExecutionSnapshot(value)
    expect(ciphertext).toMatch(/^v1:/)
    expect(ciphertext).not.toContain(value.messages[1].content)
    expect(openAgentExecutionSnapshot(ciphertext, { orgId: value.orgId, runId: value.runId, version: 1 })).toEqual(value)
  })

  it('allows opaque provider and tool credential identifiers without allowing credential values', () => {
    const value = {
      ...snapshot(),
      providerCredentialId: 'credential-provider-1',
      projectId: 'project-1',
      credentialIds: ['credential-github-1'],
    }
    const ciphertext = sealAgentExecutionSnapshot(value)
    expect(openAgentExecutionSnapshot(ciphertext, { orgId: value.orgId, runId: value.runId, version: 1 })).toEqual(value)
    expect(ciphertext).not.toContain('credential-provider-1')
    expect(ciphertext).not.toContain('credential-github-1')
  })

  it('persists only approved memory row identifiers and a content fingerprint', () => {
    const value = { ...snapshot(), useMemory: true, memoryIds: ['memory-approved-1'], memoryContentHash: 'a'.repeat(64) }
    const ciphertext = sealAgentExecutionSnapshot(value)
    const restored = openAgentExecutionSnapshot(ciphertext, { orgId: value.orgId, runId: value.runId, version: 1 })
    expect(restored.memoryIds).toEqual(['memory-approved-1'])
    expect(restored.memoryContentHash).toBe('a'.repeat(64))
    expect(JSON.stringify(restored)).not.toContain('private memory note text')
  })

  it('round-trips pending tool calls and cumulative usage for deterministic resume', () => {
    const value = snapshot()
    value.messages = [
      ...value.messages,
      {
        role: 'assistant',
        content: 'Reading the approved records.',
        toolCalls: [{ id: 'tool-call-1', type: 'function', function: { name: 'read_github_list_prs_a1b2c3d4', arguments: '{"limit":10}' } }],
      },
    ]
    value.usage = {
      promptTokens: 120,
      completionTokens: 35,
      totalTokens: 155,
      cacheReadInputTokens: 0,
      cacheWrite5mInputTokens: 0,
      cacheWrite1hInputTokens: 0,
      cacheWrite30mInputTokens: 0,
      cacheWrite12hInputTokens: 0,
      usageReported: true,
      providerRequestIds: ['req-safe-1'],
    }
    const ciphertext = sealAgentExecutionSnapshot(value)
    expect(openAgentExecutionSnapshot(ciphertext, { orgId: value.orgId, runId: value.runId, version: 1 })).toEqual(value)
    expect(ciphertext).not.toContain('read_github_list_prs_a1b2c3d4')
    expect(ciphertext).not.toContain('req-safe-1')
  })

  it('rejects malformed or oversized persisted tool-call arguments', () => {
    const value = snapshot()
    value.messages[1] = {
      role: 'assistant',
      content: 'tool',
      toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'read_records', arguments: 'x'.repeat(32_769) } }],
    }
    expect(() => sealAgentExecutionSnapshot(value)).toThrow('SNAPSHOT_INVALID')
  })

  it('rejects credential-shaped fields nested inside persisted tool arguments and observations', () => {
    const argumentsSnapshot = snapshot()
    argumentsSnapshot.messages.push({
      role: 'assistant', content: 'reading',
      toolCalls: [{ id: 'call_1', type: 'function', function: { name: 'read_records', arguments: '{"api_key":"must-not-persist"}' } }],
    })
    expect(() => sealAgentExecutionSnapshot(argumentsSnapshot)).toThrow('SNAPSHOT_INVALID')

    const observationSnapshot = snapshot()
    observationSnapshot.messages.push({
      role: 'assistant', content: 'reading',
      toolCalls: [{ id: 'call_2', type: 'function', function: { name: 'read_records', arguments: '{}' } }],
    })
    observationSnapshot.messages.push({ role: 'tool', content: '{"access_token":"must-not-persist"}', toolCallId: 'call_2' })
    observationSnapshot.completedToolCallIds = ['call_2']
    expect(() => sealAgentExecutionSnapshot(observationSnapshot)).toThrow('SNAPSHOT_INVALID')
  })

  it('binds the encrypted snapshot to its organization and run identity', () => {
    const ciphertext = sealAgentExecutionSnapshot(snapshot())
    expect(() => openAgentExecutionSnapshot(ciphertext, { orgId: 'org-other', runId: 'run-root-1', version: 1 })).toThrow(AgentSnapshotError)
    expect(() => openAgentExecutionSnapshot(ciphertext, { orgId: 'org-1', runId: 'run-other', version: 1 })).toThrow(AgentSnapshotError)
  })

  it('rejects unsupported snapshot versions before decryption', () => {
    const ciphertext = sealAgentExecutionSnapshot(snapshot())
    expect(() => openAgentExecutionSnapshot(ciphertext, { orgId: 'org-1', runId: 'run-root-1', version: 2 })).toThrow('SNAPSHOT_VERSION_UNSUPPORTED')
  })

  it('refuses credential-bearing properties instead of persisting them', () => {
    const value = { ...snapshot(), providerApiKey: 'sk-never-persist' } as unknown as AgentExecutionSnapshotV1
    expect(() => sealAgentExecutionSnapshot(value)).toThrow('SNAPSHOT_INVALID')
  })

  it('rejects provider tokens, session credentials and cookie fields', () => {
    for (const field of ['providerToken', 'sessionToken', 'sessionCookie', 'oauthSecret', 'bearerAuthorization']) {
      const value = { ...snapshot(), [field]: 'must-not-persist' } as unknown as AgentExecutionSnapshotV1
      expect(() => sealAgentExecutionSnapshot(value)).toThrow('SNAPSHOT_INVALID')
    }
  })

  it('fails closed when the encryption key is missing', () => {
    delete process.env.DATA_ENCRYPTION_KEY
    expect(() => sealAgentExecutionSnapshot(snapshot())).toThrow('SNAPSHOT_ENCRYPTION_UNAVAILABLE')
  })

  it('rejects oversized conversation state', () => {
    const value = snapshot()
    // Each message is within its own 200,000-character limit; only the total exceeds the 1 MiB snapshot bound.
    value.messages = [value.messages[0], ...Array.from({ length: 6 }, () => ({ ...value.messages[1], content: 'x'.repeat(190_000) }))]
    expect(() => sealAgentExecutionSnapshot(value)).toThrow('SNAPSHOT_TOO_LARGE')
  })
})
