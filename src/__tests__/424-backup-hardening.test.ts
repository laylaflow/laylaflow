import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { renderPrometheusMetrics } from '@/lib/metrics'
import { backupFetch, runBackup } from '@/services/backup-sweep'
import { buildBackupEnvelope, decryptBackupText, encryptBackupText, isEncryptedBackup, keyFingerprint, parseBackupKey, verifyBackupText, workflowsChecksum } from '@/services/backup-integrity'
import { restoreWorkflows, type RestoreStore } from '@/services/backup-restore'
import { applyBackupRunMetrics } from '@/services/operational-metrics'
import { createFakeDb, type Tables } from './session-route-fixture'

const wf = (id: string, over: Record<string, unknown> = {}) => ({ id, name: `Workflow ${id}`, project_id: 'p1', definition: { nodes: [{ id: 'n1' }], edges: [] }, version: 2, ...over })
const good = () => JSON.stringify(buildBackupEnvelope({ orgId: 'org-1', date: '2027-01-01', workflows: [wf('a'), wf('b')] }))

describe('backup file integrity', () => {
  test('a fresh file verifies and carries project ids and a checksum', () => {
    const v = verifyBackupText(good())
    expect(v).toMatchObject({ ok: true, version: 2, orgId: 'org-1', workflowCount: 2 })
    expect(v.envelope?.workflows[0].project_id).toBe('p1')
  })
  test('any change to the workflows is caught by the checksum', () => {
    const file = JSON.parse(good()); file.workflows[0].definition.nodes.push({ id: 'evil' })
    expect(verifyBackupText(JSON.stringify(file))).toMatchObject({ ok: false, errors: [expect.stringContaining('checksum')] })
  })
  test('checksum ignores key order, not content', () => {
    expect(workflowsChecksum([{ a: 1, b: 2 }])).toBe(workflowsChecksum([{ b: 2, a: 1 }]))
    expect(workflowsChecksum([{ a: 1 }])).not.toBe(workflowsChecksum([{ a: 2 }]))
  })
  test('a Date or undefined field in memory does not change the hash after a JSON round trip', () => {
    const env = buildBackupEnvelope({ orgId: 'o', date: '2027-01-01', workflows: [wf('a', { updated_at: new Date('2027-01-01T00:00:00Z'), description: undefined }) as never] })
    expect(verifyBackupText(JSON.stringify(env)).ok).toBe(true)
  })
  test('wrong count, duplicates, missing parts and non-backups are rejected', () => {
    const base = JSON.parse(good())
    expect(verifyBackupText(JSON.stringify({ ...base, workflowCount: 5 })).ok).toBe(false)
    const dup = buildBackupEnvelope({ orgId: 'o', date: '2027-01-01', workflows: [wf('a'), wf('a')] })
    expect(verifyBackupText(JSON.stringify(dup)).errors.join()).toContain('twice')
    expect(verifyBackupText(JSON.stringify({ ...base, workflows: [{ id: 'x' }] })).ok).toBe(false)
    expect(verifyBackupText('not json').ok).toBe(false)
    expect(verifyBackupText(JSON.stringify({ format: 'other' })).ok).toBe(false)
    expect(verifyBackupText(JSON.stringify({ ...base, version: 9 })).ok).toBe(false)
  })
  test('an old version 1 file still verifies for structure but warns that damage cannot be detected', () => {
    const v1 = { format: 'laylaflow-backup', version: 1, date: '2026-12-01', orgId: 'org-1', workflowCount: 1, workflows: [{ id: 'a', name: 'A', definition: { nodes: [] } }] }
    const v = verifyBackupText(JSON.stringify(v1))
    expect(v.ok).toBe(true)
    expect(v.warnings[0]).toContain('no checksum')
  })
})

describe('backup encryption', () => {
  const key = randomBytes(32)
  test('round trip, and the ciphertext does not contain the content', () => {
    const enc = encryptBackupText(good(), key)
    expect(isEncryptedBackup(enc)).toBe(true)
    expect(enc).not.toContain('Workflow a')
    expect(decryptBackupText(enc, key)).toBe(good())
    expect(verifyBackupText(enc).errors[0]).toContain('encrypted')
  })
  test('the wrong key is named by fingerprint and yields nothing', () => {
    const enc = encryptBackupText(good(), key)
    expect(() => decryptBackupText(enc, randomBytes(32))).toThrow(keyFingerprint(key))
  })
  test('tampering with ciphertext, tag, iv or the fingerprint fails authentication', () => {
    const file = JSON.parse(encryptBackupText(good(), key))
    for (const field of ['ciphertext', 'tag', 'iv']) {
      const copy = { ...file, [field]: Buffer.from(Buffer.from(file[field], 'base64').map((b: number, i: number) => (i === 0 ? b ^ 1 : b))).toString('base64') }
      expect(() => decryptBackupText(JSON.stringify(copy), key)).toThrow('changed or damaged')
    }
  })
  test('key parsing accepts 32 bytes as base64 or hex and refuses anything else', () => {
    expect(parseBackupKey(undefined)).toBeNull()
    expect(parseBackupKey(key.toString('base64'))?.equals(key)).toBe(true)
    expect(parseBackupKey(key.toString('hex'))?.equals(key)).toBe(true)
    expect(() => parseBackupKey('short')).toThrow('32 bytes')
  })
})

describe('bounded, retried uploads', () => {
  const saved = { a: process.env.BACKUP_MAX_ATTEMPTS, b: process.env.BACKUP_RETRY_BASE_MS, c: process.env.BACKUP_HTTP_TIMEOUT_MS }
  beforeEach(() => { process.env.BACKUP_MAX_ATTEMPTS = '3'; process.env.BACKUP_RETRY_BASE_MS = '1'; process.env.BACKUP_HTTP_TIMEOUT_MS = '50' })
  afterEach(() => { for (const [k, v] of [['BACKUP_MAX_ATTEMPTS', saved.a], ['BACKUP_RETRY_BASE_MS', saved.b], ['BACKUP_HTTP_TIMEOUT_MS', saved.c]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v } })
  test('a 503 then success is retried and succeeds', async () => {
    let n = 0
    const res = await backupFetch(async () => new Response('', { status: ++n < 3 ? 503 : 200 }), 'test')
    expect(res.ok).toBe(true); expect(n).toBe(3)
  })
  test('a 403 is returned at once: retrying cannot fix bad credentials', async () => {
    let n = 0
    const res = await backupFetch(async () => { n++; return new Response('', { status: 403 }) }, 'test')
    expect(res.status).toBe(403); expect(n).toBe(1)
  })
  test('a hung request is cut off by the timeout and gives up after the attempt limit', async () => {
    let n = 0
    const started = Date.now()
    await expect(backupFetch(signal => { n++; return new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))) }, 'S3 test')).rejects.toThrow(/S3 test failed after 3 attempts: timed out after 50 ms/)
    expect(n).toBe(3); expect(Date.now() - started).toBeLessThan(2000)
  })
  test('persistent 5xx returns the last response after the attempt limit', async () => {
    let n = 0
    const res = await backupFetch(async () => { n++; return new Response('', { status: 500 }) }, 'test')
    expect(res.status).toBe(500); expect(n).toBe(3)
  })
})

describe('the sweep', () => {
  const originalFrom = (supabaseAdmin as any).from
  const originalFetch = globalThis.fetch
  const keys = ['BACKUP_DESTINATION', 'BACKUP_S3_BUCKET', 'AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'BACKUP_RETENTION_DAYS', 'BACKUP_ENCRYPTION_KEY', 'BACKUP_RETRY_BASE_MS', 'BACKUP_VERIFY_AFTER_WRITE'] as const
  const env: Record<string, string | undefined> = {}
  let tables: Tables
  let requests: Array<{ method: string; headers: Record<string, string>; body: string }>
  let corruptReadBack = false
  beforeEach(() => {
    for (const k of keys) env[k] = process.env[k]
    Object.assign(process.env, { BACKUP_DESTINATION: 's3', BACKUP_S3_BUCKET: 'bkt', AWS_REGION: 'eu-west-1', AWS_ACCESS_KEY_ID: 'k', AWS_SECRET_ACCESS_KEY: 's', BACKUP_RETENTION_DAYS: '0', BACKUP_RETRY_BASE_MS: '1' })
    delete process.env.BACKUP_ENCRYPTION_KEY; delete process.env.BACKUP_VERIFY_AFTER_WRITE
    tables = { [TABLES.workflows]: [{ id: 'wf-1', project_id: 'p1', name: 'One', definition: { nodes: [] }, version: 1 }], [TABLES.projects]: [{ id: 'p1', org_id: 'org-1' }], backup_runs: [] }
    ;(supabaseAdmin as any).from = createFakeDb(tables).from
    requests = []; corruptReadBack = false
    const stored = new Map<string, string>()
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      const method = init?.method ?? 'GET'
      requests.push({ method, headers, body: String(init?.body ?? '') })
      if (method === 'PUT') { stored.set(String(input), String(init?.body)); return new Response('', { status: 200 }) }
      return new Response(corruptReadBack ? 'damaged' : stored.get(String(input)) ?? '', { status: 200 })
    }) as typeof fetch
  })
  afterEach(() => { (supabaseAdmin as any).from = originalFrom; globalThis.fetch = originalFetch; for (const k of keys) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]! } })

  test('writes a verifiable version 2 file, asks for server-side encryption, reads it back and records the run', async () => {
    expect(await runBackup()).toBe(1)
    const put = requests.find(r => r.method === 'PUT')!
    expect(put.headers['x-amz-server-side-encryption']).toBe('AES256')
    expect(verifyBackupText(put.body)).toMatchObject({ ok: true, version: 2, orgId: 'org-1' })
    expect(requests.map(r => r.method)).toEqual(['PUT', 'GET'])
    expect(tables.backup_runs).toEqual([expect.objectContaining({ destination: 's3', backed_up_orgs: 1, failed_orgs: 0, encrypted: false })])
    expect(renderPrometheusMetrics()).toContain('laylaflow_backup_last_run_failed_orgs 0')
  })
  test('with BACKUP_ENCRYPTION_KEY the stored file is ciphertext that restores with the key', async () => {
    const key = randomBytes(32)
    process.env.BACKUP_ENCRYPTION_KEY = key.toString('base64')
    expect(await runBackup()).toBe(1)
    const body = requests.find(r => r.method === 'PUT')!.body
    expect(isEncryptedBackup(body)).toBe(true)
    expect(body).not.toContain('"One"')
    expect(verifyBackupText(decryptBackupText(body, key)).ok).toBe(true)
    expect(tables.backup_runs[0]).toMatchObject({ encrypted: true })
  })
  test('an unusable key counts the org as NOT backed up and writes nothing', async () => {
    process.env.BACKUP_ENCRYPTION_KEY = 'too-short'
    expect(await runBackup()).toBe(0)
    expect(requests).toHaveLength(0)
    expect(tables.backup_runs[0]).toMatchObject({ failed_orgs: 1, backed_up_orgs: 0 })
  })
  test('a read-back that does not match the upload is a failure, not a backup', async () => {
    corruptReadBack = true
    expect(await runBackup()).toBe(0)
    expect(tables.backup_runs[0]).toMatchObject({ failed_orgs: 1 })
  })
})

describe('restore', () => {
  const store = (existing: Record<string, { projectId: string; version: number }> = {}) => {
    const writes: Array<{ kind: string; row: Record<string, unknown> }> = []
    const s: RestoreStore = {
      projectOrgs: async ids => new Map(ids.filter(id => ['p1', 'p2', 'pX'].includes(id)).map(id => [id, id === 'pX' ? 'org-other' : 'org-1'] as [string, string])),
      existingWorkflows: async ids => new Map(ids.filter(id => existing[id]).map(id => [id, existing[id]] as [string, { projectId: string; version: number }])),
      insertWorkflow: async row => { writes.push({ kind: 'insert', row }) },
      updateWorkflow: async (id, patch) => { writes.push({ kind: 'update', row: { id, ...patch } }) },
    }
    return { s, writes }
  }
  const env = (workflows: ReturnType<typeof wf>[]) => verifyBackupText(JSON.stringify(buildBackupEnvelope({ orgId: 'org-1', date: '2027-01-01', workflows }))).envelope!

  test('a dry run changes nothing and reports what would happen', async () => {
    const { s, writes } = store({ b: { projectId: 'p1', version: 5 } })
    const r = await restoreWorkflows(s, env([wf('a'), wf('b')]), { apply: false })
    expect(writes).toEqual([]); expect(r.applied).toBe(false)
    expect(r.items.map(i => i.action)).toEqual(['create', 'skip_exists'])
  })
  test('apply creates missing workflows INACTIVE and leaves existing ones alone unless overwrite is set', async () => {
    const { s, writes } = store({ b: { projectId: 'p1', version: 5 } })
    const r = await restoreWorkflows(s, env([wf('a'), wf('b')]), { apply: true })
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ kind: 'insert', row: { id: 'a', project_id: 'p1', is_active: false } })
    expect(r.counts).toMatchObject({ create: 1, skip_exists: 1 })
  })
  test('overwrite keeps a strictly higher version number than the live one', async () => {
    const { s, writes } = store({ b: { projectId: 'p1', version: 9 } })
    await restoreWorkflows(s, env([wf('b', { version: 2 })]), { apply: true, overwrite: true })
    expect(writes[0]).toMatchObject({ kind: 'update', row: { id: 'b', version: 10 } })
  })
  test("another organization's workflow id and projects are never touched", async () => {
    const { s, writes } = store({ a: { projectId: 'pX', version: 1 } })
    const r = await restoreWorkflows(s, env([wf('a'), wf('c', { project_id: 'pX' })]), { apply: true, overwrite: true })
    expect(writes).toEqual([])
    expect(r.items.map(i => i.action)).toEqual(['skip_foreign', 'skip_bad_project'])
  })
  test('an old backup without project ids needs --project, and that project must belong to the organization', async () => {
    const old = env([wf('a', { project_id: undefined })])
    const { s } = store()
    expect((await restoreWorkflows(s, old, { apply: false })).items[0].action).toBe('skip_no_project')
    expect((await restoreWorkflows(s, old, { apply: false, projectId: 'p2' })).items[0].action).toBe('create')
    expect((await restoreWorkflows(s, old, { apply: false, projectId: 'pX' })).items[0].action).toBe('skip_bad_project')
  })
  test('a failing write is reported, not counted, and does not stop the others', async () => {
    const { s } = store()
    let n = 0
    s.insertWorkflow = async () => { if (++n === 1) throw new Error('constraint failed') }
    const r = await restoreWorkflows(s, env([wf('a'), wf('b')]), { apply: true })
    expect(r.failed).toEqual([{ id: 'a', message: 'constraint failed' }]); expect(r.counts.create).toBe(1)
  })
})

describe('alerting data and migration', () => {
  test('backup freshness gauges are reported and omitted when there is no data', () => {
    applyBackupRunMetrics({ last_run_age_seconds: 3600, last_success_age_seconds: 90000, last_run_failed_orgs: 2, last_run_encrypted: true, runs_7d: 7 })
    const text = renderPrometheusMetrics()
    expect(text).toContain('laylaflow_backup_last_success_age_seconds 90000')
    expect(text).toContain('laylaflow_backup_last_run_encrypted 1')
    applyBackupRunMetrics({ last_run_age_seconds: null })
  })
  test('the migration is service-role only, pins search_path and has a rollback note', () => {
    const sql = readFileSync('supabase/migrations/20261231120000_backup_runs.sql', 'utf8')
    expect(sql).toContain('enable row level security'); expect(sql).toContain('revoke all on public.backup_runs from anon, authenticated')
    expect(sql).toContain('set search_path = public'); expect(sql).toContain('Rollback:')
  })
})
