import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'

type Call = { op: string; table: string; args: unknown[]; filters: [string, string, unknown][] }
let calls: Call[] = []
let failAll = false
let selectRows: unknown[] = []

function builder(table: string) {
  const call: Call = { op: 'select', table, args: [], filters: [] }
  const result = () => (failAll ? { data: null, error: { message: 'down' } } : { data: call.op === 'select' ? selectRows : { id: 'log-1' }, error: null })
  const b: any = {
    insert: (v: unknown) => { call.op = 'insert'; call.args = [v]; return b },
    update: (v: unknown) => { call.op = 'update'; call.args = [v]; return b },
    delete: () => { call.op = 'delete'; return b },
    select: () => b,
    eq: (c: string, v: unknown) => { call.filters.push(['eq', c, v]); return b },
    lt: (c: string, v: unknown) => { call.filters.push(['lt', c, v]); return b },
    order: () => b, limit: () => b,
    single: () => { calls.push(call); return Promise.resolve(result()) },
    then: (res: any, rej: any) => { calls.push(call); return Promise.resolve(result()).then(res, rej) },
  }
  return b
}
// Stub the real client's `from` and put it back afterwards (a module mock would leak into later test files).
import { supabaseAdmin } from '@/lib/db'
import * as log from '@/services/knowledge-ingestion-log'
const originalFrom = (supabaseAdmin as any).from
beforeAll(() => { (supabaseAdmin as any).from = builder })
afterAll(() => { (supabaseAdmin as any).from = originalFrom })

beforeEach(() => { calls = []; failAll = false; selectRows = [] })

describe('upload history', () => {
  test('start records org, project, file and user and returns the id', async () => {
    const id = await log.startIngestionRecord({ orgId: 'o1', projectId: 'p1', sourcePath: 'a.docx', userId: 'u1' })
    expect(id).toBe('log-1')
    expect(calls[0].args[0]).toMatchObject({ org_id: 'o1', project_id: 'p1', source_path: 'a.docx', created_by: 'u1' })
  })
  test('finish stores the document on success and a bounded safe message on failure', async () => {
    await log.finishIngestionRecord('log-1', { ok: true, documentId: 'doc-1', chunks: 3 })
    expect(calls[0].args[0]).toMatchObject({ status: 'ready', document_id: 'doc-1', chunks: 3 })
    await log.finishIngestionRecord('log-1', { ok: false, message: 'x'.repeat(1000) })
    expect((calls[1].args[0] as any).status).toBe('failed')
    expect((calls[1].args[0] as any).error.length).toBe(log.MAX_ERROR_LENGTH)
    expect(calls[1].filters).toContainEqual(['eq', 'id', 'log-1'])
  })
  test('logging problems never throw into the upload', async () => {
    failAll = true
    expect(await log.startIngestionRecord({ orgId: 'o', projectId: 'p', sourcePath: 'f' })).toBeNull()
    await expect(log.finishIngestionRecord('log-1', { ok: true, documentId: 'd', chunks: 1 })).resolves.toBeUndefined()
    await expect(log.finishIngestionRecord(null, { ok: false, message: 'm' })).resolves.toBeUndefined()
  })
  test('listing closes dead processing rows and old rows for this organization only, then reads this organization only', async () => {
    selectRows = [{ id: 'a', status: 'failed' }]
    const rows = await log.listIngestionRecords('org-9', 5)
    expect(rows).toEqual(selectRows as any)
    const stale = calls.find((c) => c.op === 'update')!
    expect((stale.args[0] as any).status).toBe('failed')
    expect(stale.filters).toContainEqual(['eq', 'org_id', 'org-9'])
    expect(stale.filters).toContainEqual(['eq', 'status', 'processing'])
    const trim = calls.find((c) => c.op === 'delete')!
    expect(trim.filters).toContainEqual(['eq', 'org_id', 'org-9'])
    const read = calls.find((c) => c.op === 'select')!
    expect(read.filters).toContainEqual(['eq', 'org_id', 'org-9'])
  })
  test('a read failure is reported, not hidden', async () => {
    failAll = true
    await expect(log.listIngestionRecords('o')).rejects.toThrow('Failed to read upload history')
  })
})

describe('wiring and migration', () => {
  const route = fs.readFileSync('src/app/api/v1/knowledge-base/route.ts', 'utf8')
  test('every way out after the attempt starts is recorded', () => {
    const after = route.slice(route.indexOf('startIngestionRecord('))
    expect(after).toContain("finishIngestionRecord(recordId, { ok: true")
    const returns = after.split('\n').filter((l) => /^\s*return (forbidden|badRequest|serverError|serviceUnavailable|NextResponse\.json|created)/.test(l))
    // Only the success response may return without going through refuse().
    expect(returns.filter((l) => !l.includes('created(')).length).toBe(0)
  })
  test('the history route is scoped to the caller organization', () => {
    const src = fs.readFileSync('src/app/api/v1/knowledge-base/ingestions/route.ts', 'utf8')
    expect(src).toContain('listIngestionRecords(ctx.orgId')
  })
  test('the table is service-role only', () => {
    const sql = fs.readFileSync('supabase/migrations/0242_knowledge_ingestion_log.sql', 'utf8')
    expect(sql).toContain('enable row level security')
    expect(sql).toContain('revoke all on public.knowledge_ingestion_log from public, anon, authenticated')
    expect(sql).not.toMatch(/grant [^;]*to (anon|authenticated)/)
    expect(sql).toContain('Rollback:')
  })
})
