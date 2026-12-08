/**
 * §17 Test 2: Organization Isolation
 *
 * AUDIT-008 fix: this file previously reimplemented the access-control
 * contract locally instead of testing the real code. It now imports and
 * calls the actual `verifyOrgAccess` from src/lib/api-handler.ts, with
 * `supabaseAdmin.from` monkey-patched to read from an in-memory fixture
 * table (see supabase-mock.ts) instead of a live Supabase project.
 *
 * This is also a regression test for AUDIT-001 (organizations/[id] had no
 * ownership check) and AUDIT-005 (RAG query accepted an unverified
 * projectId): both are exercised below via the same verifyOrgAccess /
 * getOrgProjectIds functions the fixed routes now call.
 */
import { describe, it, expect, beforeEach } from 'bun:test'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { verifyOrgAccess, getOrgProjectIds } from '@/lib/api-handler'
import { createFakeSupabaseFrom, type FakeRow } from './supabase-mock'

const rowsByTable: Record<string, FakeRow[]> = {}

function resetFixtures() {
  for (const key of Object.keys(rowsByTable)) delete rowsByTable[key]

  rowsByTable[TABLES.organizations] = [
    { id: 'org-123', name: 'Acme' },
    { id: 'org-OTHER', name: 'Other Team' },
  ]

  rowsByTable[TABLES.projects] = [
    { id: 'proj-1', org_id: 'org-123', name: 'Marketing' },
    { id: 'proj-OTHER', org_id: 'org-OTHER', name: 'Other Project' },
  ]

  // Project-scoped resource (credentials/webhooks/environments/knowledge_base
  // all use the same join pattern: resource.projects.org_id)
  rowsByTable[TABLES.credentials] = [
    { id: 'cred-1', project_id: 'proj-1', name: 'Slack OAuth', projects: { org_id: 'org-123' } },
    { id: 'cred-2', project_id: 'proj-OTHER', name: 'Other Cred', projects: { org_id: 'org-OTHER' } },
  ]

  // Execution-scoped: execution -> workflow -> project -> org
  rowsByTable[TABLES.executions] = [
    {
      id: 'exec-1',
      workflow_id: 'wf-1',
      workflows: { project_id: 'proj-1', projects: { org_id: 'org-123' } },
    },
    {
      id: 'exec-2',
      workflow_id: 'wf-2',
      workflows: { project_id: 'proj-OTHER', projects: { org_id: 'org-OTHER' } },
    },
  ]
  ;(supabaseAdmin as any).from = createFakeSupabaseFrom(rowsByTable)
}

describe('Organization Isolation — real verifyOrgAccess()', () => {
  beforeEach(resetFixtures)

  describe('organizations table (AUDIT-001 regression)', () => {
    it('allows a caller to access their own organization', async () => {
      const result = await verifyOrgAccess(TABLES.organizations, 'org-123', 'org-123')
      expect(result).not.toBeNull()
      expect(result!.id).toBe('org-123')
    })

    it('denies a caller access to a different organization', async () => {
      const result = await verifyOrgAccess(TABLES.organizations, 'org-OTHER', 'org-123')
      expect(result).toBeNull()
    })
  })

  describe('project-scoped resources (credentials, webhooks, environments, knowledge_base)', () => {
    it('allows access when the resource project belongs to the caller org', async () => {
      const result = await verifyOrgAccess(TABLES.credentials, 'cred-1', 'org-123')
      expect(result).not.toBeNull()
      expect(result!.id).toBe('cred-1')
    })

    it('denies access when the resource project belongs to a different org', async () => {
      const result = await verifyOrgAccess(TABLES.credentials, 'cred-2', 'org-123')
      expect(result).toBeNull()
    })

    it('denies access when the resource does not exist', async () => {
      const result = await verifyOrgAccess(TABLES.credentials, 'cred-does-not-exist', 'org-123')
      expect(result).toBeNull()
    })

    it('propagates database failures instead of treating them as missing resources', async () => {
      ;(supabaseAdmin as any).from = () => {
        const query = {
          select: () => query,
          eq: () => query,
          maybeSingle: async () => ({ data: null, error: { code: '08006', message: 'database connection lost' } }),
        }
        return query
      }

      await expect(verifyOrgAccess(TABLES.credentials, 'cred-1', 'org-123'))
        .rejects.toMatchObject({ message: 'database connection lost' })
    })
  })

  describe('execution-scoped resources (executions, node_executions)', () => {
    it('allows access via execution -> workflow -> project -> org chain', async () => {
      const result = await verifyOrgAccess(TABLES.executions, 'exec-1', 'org-123')
      expect(result).not.toBeNull()
      expect(result!.id).toBe('exec-1')
    })

    it('denies access when the execution belongs to a different org', async () => {
      const result = await verifyOrgAccess(TABLES.executions, 'exec-2', 'org-123')
      expect(result).toBeNull()
    })
  })

  describe('getOrgProjectIds (AUDIT-005 regression — used by the RAG query route)', () => {
    it('only returns project IDs belonging to the caller org', async () => {
      const ids = await getOrgProjectIds('org-123')
      expect(ids).toEqual(['proj-1'])
      expect(ids).not.toContain('proj-OTHER')
    })
  })
})
