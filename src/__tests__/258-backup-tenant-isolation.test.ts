import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { runBackup } from '@/services/backup-sweep'
import { createFakeDb, type Tables } from './session-route-fixture'

describe('backup sweep tenant isolation', () => {
  const originalFrom = (supabaseAdmin as any).from
  const originalFetch = globalThis.fetch
  const envKeys = ['BACKUP_DESTINATION', 'BACKUP_S3_BUCKET', 'AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'BACKUP_RETENTION_DAYS'] as const
  const originalEnv: Record<string, string | undefined> = {}
  let tables: Tables
  let writes: Array<{ url: string; body: string }>
  let failProjectLookup = false

  beforeEach(() => {
    for (const key of envKeys) originalEnv[key] = process.env[key]
    process.env.BACKUP_DESTINATION = 's3'
    process.env.BACKUP_S3_BUCKET = 'laylaflow-test-bucket'
    process.env.AWS_REGION = 'eu-west-1'
    process.env.AWS_ACCESS_KEY_ID = 'test-access-key'
    process.env.AWS_SECRET_ACCESS_KEY = 'test-secret-key'
    process.env.BACKUP_RETENTION_DAYS = '0'

    tables = {
      [TABLES.workflows]: [
        { id: 'wf-1', project_id: 'project-1', name: 'Workflow one', definition: { nodes: [], edges: [] }, version: 1 },
        { id: 'wf-2', project_id: 'project-2', name: 'Workflow two', definition: { nodes: [], edges: [] }, version: 1 },
      ],
      [TABLES.projects]: [
        { id: 'project-1', org_id: 'org-1' },
        { id: 'project-2', org_id: 'org-2' },
      ],
    }
    failProjectLookup = false
    const fake = createFakeDb(tables, {
      failure: (table, op) => table === TABLES.projects && op === 'select' && failProjectLookup
        ? { message: 'project ownership lookup unavailable' }
        : null,
    })
    ;(supabaseAdmin as any).from = fake.from

    writes = []
    const stored = new Map<string, string>()
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') return new Response(stored.get(String(input)) ?? '', { status: 200 }) // read-back
      stored.set(String(input), String(init?.body ?? ''))
      writes.push({ url: String(input), body: String(init?.body ?? '') })
      return new Response('', { status: 200 })
    }) as typeof fetch
  })

  afterEach(() => {
    ;(supabaseAdmin as any).from = originalFrom
    globalThis.fetch = originalFetch
    for (const key of envKeys) {
      if (originalEnv[key] === undefined) delete process.env[key]
      else process.env[key] = originalEnv[key]!
    }
  })

  test('writes each organization to a separate backup object', async () => {
    expect(await runBackup()).toBe(2)
    expect(writes).toHaveLength(2)
    const backups = writes.map(write => JSON.parse(write.body))
    expect(backups.map(backup => backup.orgId).sort()).toEqual(['org-1', 'org-2'])
    expect(backups.find(backup => backup.orgId === 'org-1').workflows.map((wf: { id: string }) => wf.id)).toEqual(['wf-1'])
    expect(backups.find(backup => backup.orgId === 'org-2').workflows.map((wf: { id: string }) => wf.id)).toEqual(['wf-2'])
    expect(writes.some(write => write.url.includes('org-unknown'))).toBe(false)
  })

  test('paginates all workflows instead of silently truncating at the database row cap', async () => {
    tables[TABLES.workflows] = Array.from({ length: 501 }, (_, index) => ({
      id: `wf-${index + 1}`,
      project_id: 'project-1',
      name: `Workflow ${index + 1}`,
      definition: { nodes: [], edges: [] },
      version: 1,
    }))
    tables[TABLES.projects] = [{ id: 'project-1', org_id: 'org-1' }]

    expect(await runBackup()).toBe(1)
    expect(writes).toHaveLength(1)
    const backup = JSON.parse(writes[0].body)
    expect(backup.workflowCount).toBe(501)
    expect(backup.workflows).toHaveLength(501)
  })

  test('does not write or prune backups when project ownership lookup fails', async () => {
    failProjectLookup = true
    expect(await runBackup()).toBe(0)
    expect(writes).toHaveLength(0)
  })

  test('does not write backups when any workflow project cannot be resolved', async () => {
    tables[TABLES.projects] = [{ id: 'project-1', org_id: 'org-1' }]
    expect(await runBackup()).toBe(0)
    expect(writes).toHaveLength(0)
  })

  test('does not write backups when a project has no organization owner', async () => {
    tables[TABLES.projects] = [
      { id: 'project-1', org_id: 'org-1' },
      { id: 'project-2', org_id: null },
    ]
    expect(await runBackup()).toBe(0)
    expect(writes).toHaveLength(0)
  })
})
