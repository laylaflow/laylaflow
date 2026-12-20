import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { supabaseAdmin } from '@/lib/db'
import { resolveNodeCredential } from '@/services/execution-engine'
import { clearExecutionCredentialCache } from '@/services/execution-cancel'
import {
  assertManagedConnectionAllowed,
  invalidateManagedConnectionsCache,
  loadManagedConnectionMap,
  managedConnectionViolationReason,
} from '@/services/managed-connections'
import { analyzeCredentialGaps, buildDraftReview, type DraftReviewData } from '@/services/ai/draft-review'
import { evaluatePublishGate } from '@/services/workflow-publish-gate'
import { encryptCredential } from '@/services/credential-vault'
import { createFakeDb, type Row, type Tables } from './session-route-fixture'

/**
 * Managed connections — the company-owned connection enforcement layer.
 * Covers the designation service (fake DB), the two run-time gates
 * (executeIntegrationOperation and resolveNodeCredential), the publish-time
 * projection in draft review, and the publish-gate refusal.
 */

// Load a private copy of the executor. Bun's mock.module is process-wide and other files stub
// '@/services/integration-manager'; a cache-busting query gives this file the real implementation
// regardless of file order (tsc cannot see through the variable specifier, hence the cast).
const realManagerSpecifier = '@/services/integration-manager?real'
const { executeIntegrationOperation } = (await import(realManagerSpecifier)) as typeof import('@/services/integration-manager')

const tables: Tables = {}
const fake = createFakeDb(tables)
const original = {
  from: (supabaseAdmin as unknown as { from: unknown }).from,
  rpc: (supabaseAdmin as unknown as { rpc: unknown }).rpc,
}

beforeAll(() => {
  ;(supabaseAdmin as unknown as { from: unknown }).from = fake.from
  ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = fake.rpc
})

afterAll(() => {
  ;(supabaseAdmin as unknown as { from: unknown }).from = original.from
  ;(supabaseAdmin as unknown as { rpc: unknown }).rpc = original.rpc
})

beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  invalidateManagedConnectionsCache()
})

const seedDesignation = (over: Row = {}) => {
  tables.org_managed_connections = tables.org_managed_connections || []
  tables.org_managed_connections.push({
    id: 'omc-1',
    org_id: 'org-a',
    integration_key: 'slack',
    credential_id: 'cred-company',
    created_at: new Date().toISOString(),
    credentials: { name: 'Company Slack' },
    ...over,
  })
}

const runScope = (orgId = 'org-a') =>
  executeIntegrationOperation('cred-1', 'definitely_missing_op', {}, undefined, {
    projectId: 'p1',
    integrationId: 'slack',
    requireValid: true,
    orgId,
  })

describe('managed-connections service', () => {
  test('an app with no designation is always allowed', async () => {
    const verdict = await assertManagedConnectionAllowed('org-a', 'slack', 'cred-1')
    expect(verdict.ok).toBe(true)
  })

  test('a managed app refuses credentials other than the pinned company connection and names it', async () => {
    seedDesignation()
    const verdict = await assertManagedConnectionAllowed('org-a', 'slack', 'cred-1')
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.error).toContain('Company Slack')
  })

  test('the pinned company connection itself is allowed', async () => {
    seedDesignation()
    const verdict = await assertManagedConnectionAllowed('org-a', 'slack', 'cred-company')
    expect(verdict.ok).toBe(true)
  })

  test('designations are cached for the org until invalidated', async () => {
    seedDesignation()
    const first = await assertManagedConnectionAllowed('org-a', 'slack', 'cred-1')
    expect(first.ok).toBe(false)

    // Remove the designation behind the cache: the TTL keeps the old answer.
    tables.org_managed_connections = []
    const cached = await assertManagedConnectionAllowed('org-a', 'slack', 'cred-1')
    expect(cached.ok).toBe(false)

    invalidateManagedConnectionsCache('org-a')
    const after = await assertManagedConnectionAllowed('org-a', 'slack', 'cred-1')
    expect(after.ok).toBe(true)
  })

  test('a policy lookup failure fails closed instead of silently allowing', async () => {
    seedDesignation()
    tables.org_managed_connections = []
    const failing = createFakeDb(tables, { failure: () => ({ message: 'down' }) })
    ;(supabaseAdmin as unknown as { from: unknown }).from = failing.from
    try {
      const verdict = await assertManagedConnectionAllowed('org-a', 'slack', 'cred-1')
      expect(verdict.ok).toBe(false)
      if (!verdict.ok) expect(verdict.error).toContain('temporarily unavailable')
    } finally {
      ;(supabaseAdmin as unknown as { from: unknown }).from = fake.from
    }
  })

  test('a not-yet-deployed policy table (PGRST205) means no designations, not an outage', async () => {
    const missing = createFakeDb(tables, { failure: () => ({ code: 'PGRST205', message: 'Could not find the table' }) })
    ;(supabaseAdmin as unknown as { from: unknown }).from = missing.from
    try {
      const map = await loadManagedConnectionMap('org-a')
      expect(map.byIntegration.size).toBe(0)
      const verdict = await assertManagedConnectionAllowed('org-a', 'slack', 'cred-1')
      expect(verdict.ok).toBe(true)
    } finally {
      ;(supabaseAdmin as unknown as { from: unknown }).from = fake.from
      invalidateManagedConnectionsCache()
    }
  })

  test('managedConnectionViolationReason reports the company connection for non-designated credentials', () => {
    seedDesignation()
    return loadManagedConnectionMap('org-a').then(map => {
      expect(managedConnectionViolationReason(map, 'slack', 'cred-1')).toContain('Company Slack')
      expect(managedConnectionViolationReason(map, 'slack', 'cred-company')).toBeNull()
      expect(managedConnectionViolationReason(map, 'github', 'cred-1')).toBeNull()
    })
  })
})

describe('run-time enforcement', () => {
  test('executeIntegrationOperation refuses a personal credential on a managed app', async () => {
    tables.credentials = [{
      id: 'cred-1',
      integration_id: 'slack',
      auth_type: 'oauth2',
      project_id: 'p1',
      is_valid: true,
      encrypted_data: encryptCredential({ access_token: 'x' }),
      projects: { org_id: 'org-a' },
    }]
    seedDesignation()
    const result = await runScope()
    expect(result.code).toBe('MANAGED_CONNECTION_REQUIRED')
    expect(result.retryable).toBe(false)
    expect(result.error).toContain('company connection')
  })

  test('executeIntegrationOperation proceeds past the gate when the app is unmanaged', async () => {
    tables.credentials = [{
      id: 'cred-1',
      integration_id: 'slack',
      auth_type: 'oauth2',
      project_id: 'p1',
      is_valid: true,
      encrypted_data: encryptCredential({ access_token: 'x' }),
      projects: { org_id: 'org-a' },
    }]
    // No designation seeded: the missing operation error proves the managed
    // gate did not block this step.
    const result = await runScope()
    expect(result.code).toBeUndefined()
    expect(result.error).toContain("Operation 'definitely_missing_op' not found")
  })

  test('executeIntegrationOperation allows the pinned company connection through the gate', async () => {
    tables.credentials = [{
      id: 'cred-company',
      integration_id: 'slack',
      auth_type: 'oauth2',
      project_id: 'p1',
      is_valid: true,
      encrypted_data: encryptCredential({ access_token: 'x' }),
      projects: { org_id: 'org-a' },
    }]
    seedDesignation()
    const result = await executeIntegrationOperation('cred-company', 'definitely_missing_op', {}, undefined, {
      projectId: 'p1',
      integrationId: 'slack',
      requireValid: true,
      orgId: 'org-a',
    })
    expect(result.code).toBeUndefined()
    expect(result.error).toContain("Operation 'definitely_missing_op' not found")
  })

  test('resolveNodeCredential refuses a personal credential on a managed app (vault executors)', async () => {
    tables.credentials = [{
      id: 'cred-1',
      integration_id: 'slack',
      auth_type: 'oauth2',
      project_id: 'p1',
      is_valid: true,
      encrypted_data: encryptCredential({ access_token: 'x' }),
    }]
    seedDesignation()
    let thrown: unknown = null
    try {
      await resolveNodeCredential('exec-1', 'p1', { credentialId: 'cred-1' }, 'org-a')
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as Error).message).toContain('Company Slack')
    clearExecutionCredentialCache('exec-1')
  })

  test('resolveNodeCredential resolves normally when the app is unmanaged', async () => {
    tables.credentials = [{
      id: 'cred-1',
      integration_id: 'slack',
      auth_type: 'oauth2',
      project_id: 'p1',
      is_valid: true,
      encrypted_data: encryptCredential({ access_token: 'x' }),
    }]
    const vault = await resolveNodeCredential('exec-2', 'p1', { credentialId: 'cred-1' }, 'org-a')
    expect(vault?.__integrationId).toBe('slack')
    clearExecutionCredentialCache('exec-2')
  })
})

describe('publish-time projection', () => {
  const managedData = (over: Partial<DraftReviewData> = {}): DraftReviewData => ({
    credentials: [
      { id: 'cred-personal', integration_id: 'slack', name: 'Personal', auth_type: 'oauth2', is_valid: true },
      { id: 'cred-company', integration_id: 'slack', name: 'Company Slack', auth_type: 'oauth2', is_valid: true },
    ],
    customConnectors: [],
    workflows: [],
    localRagProvider: false,
    managedConnections: {
      byIntegration: new Map([['slack', [{
        id: 'omc-1',
        integrationKey: 'slack',
        credentialId: 'cred-company',
        credentialName: 'Company Slack',
        createdAt: new Date().toISOString(),
      }]]]),
    },
    ...over,
  })

  test('a first-party step on a non-company connection is flagged and the gap names the company connection', () => {
    const definition = {
      nodes: [{ id: 'n1', type: 'slack_message' as const, position: { x: 0, y: 0 }, data: { label: 'Post', credentialId: 'cred-personal' } }],
      edges: [],
    }
    const { gaps } = analyzeCredentialGaps(definition, managedData())
    expect(gaps[0].satisfied).toBe(false)
    expect(gaps[0].reason).toContain('Company Slack')

    const review = buildDraftReview(definition, managedData())
    expect(review.publishRequirements.managedConnectionViolations).toHaveLength(1)
    expect(review.publishRequirements.managedConnectionViolations[0].nodeId).toBe('n1')
    expect(review.missingCredentials.some(gap => gap.nodeId === 'n1')).toBe(true)
  })

  test('an App Action node running on the company connection is clean', () => {
    const definition = {
      nodes: [{ id: 'n2', type: 'integration_action' as const, position: { x: 0, y: 0 }, data: { label: 'Send', integration: 'slack', operation: 'send_message', credentialId: 'cred-company' } }],
      edges: [],
    }
    const review = buildDraftReview(definition, managedData())
    expect(review.publishRequirements.managedConnectionViolations).toHaveLength(0)
    const { gaps } = analyzeCredentialGaps(definition, managedData())
    expect(gaps[0].satisfied).toBe(true)
  })

  test('with no designations the review behaves exactly as before', () => {
    const definition = {
      nodes: [{ id: 'n1', type: 'slack_message' as const, position: { x: 0, y: 0 }, data: { label: 'Post', credentialId: 'cred-personal' } }],
      edges: [],
    }
    const review = buildDraftReview(definition, managedData({ managedConnections: undefined }))
    expect(review.publishRequirements.managedConnectionViolations).toHaveLength(0)
    expect(review.missingCredentials).toHaveLength(0)
  })

  test('the publish gate refuses managed violations before any proof is requested', () => {
    const decision = evaluatePublishGate({
      requiresMfaStepUp: false,
      mfaStepUpWrites: [],
      requiresExplicitConfirmation: false,
      unapprovedWrites: [],
      approvalGuardedWrites: 0,
      managedConnectionViolations: [{ nodeId: 'n1', label: 'Post', summary: 'must run on "Company Slack"' }],
    }, { confirmPublish: true, mfaCode: undefined, hasVerifiedFactors: true, isApiToken: false })
    expect(decision.ok).toBe(false)
    if (!decision.ok) {
      expect(decision.code).toBe('MANAGED_CONNECTION_REQUIRED')
      expect(decision.httpStatus).toBe(400)
      expect(decision.managedConnectionViolations[0].nodeId).toBe('n1')
    }
  })

  test('an ungated definition still publishes when no managed violations exist', () => {
    const decision = evaluatePublishGate({
      requiresMfaStepUp: false,
      mfaStepUpWrites: [],
      requiresExplicitConfirmation: false,
      unapprovedWrites: [],
      approvalGuardedWrites: 0,
      managedConnectionViolations: [],
    }, { confirmPublish: true, mfaCode: undefined, hasVerifiedFactors: true, isApiToken: false })
    expect(decision.ok).toBe(true)
  })
})

describe('managed-connections contracts', () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8')

  test('the migration creates the designation table service-role only', () => {
    const migration = read('supabase/migrations/0219_org_managed_connections.sql')
    expect(migration).toContain('create table if not exists public.org_managed_connections')
    expect(migration).toContain('references public.credentials(id) on delete cascade')
    expect(migration).toContain('unique (org_id, integration_key, credential_id)')
    expect(migration).toContain('enable row level security')
    expect(migration).toContain('revoke all on public.org_managed_connections from anon, authenticated')
  })

  test('the run-time gates and the publish gate all enforce the policy', () => {
    expect(read('src/services/integration-manager.ts')).toContain('MANAGED_CONNECTION_REQUIRED')
    expect(read('src/services/execution-engine.ts')).toContain('assertManagedConnectionAllowed')
    expect(read('src/services/workflow-publish-gate.ts')).toContain("'MANAGED_CONNECTION_REQUIRED'")
    expect(read('src/services/workflow-publish.ts')).toContain('loadManagedConnectionMap')
    expect(read('src/app/api/v1/workflows/[id]/route.ts')).toContain('enforcePublishGate')
    expect(read('src/app/api/v1/ai/workflows/review/route.ts')).toContain('loadManagedConnectionMap')
    expect(read('src/lib/api-handler.ts')).toContain('[TABLES.org_managed_connections]')
  })

  test('the admin routes gate writes to owner/admin and invalidate the cache', () => {
    const routes = read('src/app/api/v1/governance/managed-connections/route.ts')
    expect(routes).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(routes).toContain('invalidateManagedConnectionsCache(ctx.orgId)')
    expect(routes).toContain('loadIntegrationManifest(integrationKey)')
    expect(routes).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
    const deleteRoute = read('src/app/api/v1/governance/managed-connections/[id]/route.ts')
    expect(deleteRoute).toContain('verifyOrgAccess(TABLES.org_managed_connections, id, ctx.orgId)')
    expect(deleteRoute).toContain('invalidateManagedConnectionsCache(ctx.orgId)')
  })
})
