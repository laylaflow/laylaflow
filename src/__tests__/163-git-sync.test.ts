/**
 * Git Sync — validation, export commit flow, import plan/apply, org scoping
 * and audit-run recording. GitHub is stubbed at the fetch layer with a DNS
 * pin for api.github.com (same pattern as the provider tests); the database
 * is an in-memory stand-in covering the queries the service makes.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import dns from 'node:dns'
import { PROVIDER_HOSTS, PROVIDER_TEST_IP } from './provider-test-dns'
import { supabaseAdmin } from '@/lib/db'
import { encryptCredential } from '@/services/credential-vault'
import {
  validateGitSyncTarget,
  gitSyncFilePath,
  buildWorkflowExportFile,
  exportWorkflowsToGit,
  planImportFromGit,
  importWorkflowsFromGit,
} from '@/services/git-sync'

// Pin api.github.com so safeFetch's DNS rebinding guard resolves locally.
mock.module('node:dns/promises', () => ({
  lookup: async (host: string) => {
    // Any file's mock may be the last one registered, so every mock pins the shared provider hosts.
    if (host === 'api.github.com' || PROVIDER_HOSTS.includes(host)) return [{ address: PROVIDER_TEST_IP, family: 4 }]
    // Delegating fallback (same pattern as provider-test-dns.ts): hosts this
    // file does not pin resolve through the real resolver. bun keeps the
    // FIRST dns/promises registration for dynamically imported modules, so a
    // throwing fallback here would poison every later file in the same
    // process (for example the delegation evals in 87).
    return new Promise((resolve, reject) =>
      dns.lookup(host, { all: true, verbatim: true }, (err, addresses) =>
        err ? reject(err) : resolve(addresses as Array<{ address: string; family: number }>)),
    )
  },
}))

type Row = Record<string, any>
const originalFrom = (supabaseAdmin as any).from
const originalRpc = (supabaseAdmin as any).rpc

afterEach(() => {
  ;(supabaseAdmin as any).from = originalFrom
  ;(supabaseAdmin as any).rpc = originalRpc
})
afterAll(() => {
  ;(supabaseAdmin as any).from = originalFrom
  ;(supabaseAdmin as any).rpc = originalRpc
})

// ─── In-memory database stand-in ─────────────────────────────────────────────

function makeDb(tables: Record<string, Row[]>, opts?: { onCreateWorkflow?: (args: Row) => void; onInsertVersion?: (row: Row) => void }) {
  const rpcCalls: Array<{ name: string; args: Row }> = []
  const rpc = (name: string, args: Row) => {
    rpcCalls.push({ name, args })
    if (name === 'create_workflow_with_version' && opts?.onCreateWorkflow) {
      opts.onCreateWorkflow(args)
      return Promise.resolve({ data: { id: args.p_workflow_id }, error: null })
    }
    return Promise.resolve({ data: null, error: null })
  }
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = []
    let patch: Row | null = null
    let selected: string[] | null = null
    let limitN: number | null = null
    let orderAsc = true
    const run = () => {
      let hit = (tables[table] ?? []).filter(r => filters.every(f => f(r)))
      if (orderAsc) hit = [...hit].sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')))
      if (limitN !== null) hit = hit.slice(0, limitN)
      if (patch) {
        for (const r of hit) Object.assign(r, patch)
        return { data: selected ? hit.map(r => Object.fromEntries(selected!.map(c => [c, r[c]]))) : null, error: null }
      }
      return { data: selected ? hit.map(r => Object.fromEntries(selected!.map(c => [c, r[c]]))) : hit, error: null }
    }
    const b: any = {
      select(_c?: string) {
        if (_c && _c !== '*') selected = _c.split(',').map(c => c.trim().split('(')[0])
        return b
      },
      eq(f: string, v: unknown) { filters.push(r => String(r[f]) === String(v)); return b },
      in(f: string, v: unknown[]) { const allowed = v.map(String); filters.push(r => allowed.includes(String(r[f]))); return b },
      order(_f?: string, o?: { ascending?: boolean }) { orderAsc = o?.ascending !== false; return b },
      limit(n?: number) { limitN = n ?? null; return b },
      range(_a?: number, _b?: number) { return b },
      update(p: Row) { patch = p; return b },
      insert(row: Row) {
        const rows = Array.isArray(row) ? row : [row]
        for (const r of rows) (tables[table] ??= []).push(r)
        if (table === 'workflow_versions' && opts?.onInsertVersion) for (const r of rows) opts.onInsertVersion(r)
        return b
      },
      delete() { return b },
      upsert(row: Row) {
        const rows = Array.isArray(row) ? row : [row]
        for (const r of rows) (tables[table] ??= []).push(r)
        return b
      },
      maybeSingle() { const r = run(); const data = Array.isArray(r.data) ? (r.data[0] ?? null) : r.data; return Promise.resolve({ ...r, data }) },
      single() { return b.maybeSingle() },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(run()).then(res, rej) },
    }
    return b
  }
  return { from, rpc, rpcCalls, tables }
}

// ─── GitHub fetch stub ───────────────────────────────────────────────────────

let calls: Array<{ method: string; path: string; body: any }> = []
let routes: Array<{ match: (method: string, path: string) => boolean; status: number; body: unknown }> = []
const realFetch = globalThis.fetch

beforeEach(() => {
  calls = []
  routes = []
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const method = String(init?.method ?? 'GET').toUpperCase()
    const path = String(url).replace(/^https?:\/\/[^/]+/, '')
    let body: unknown = null
    try { body = typeof init?.body === 'string' ? JSON.parse(init.body) : null } catch { body = null }
    calls.push({ method, path, body })
    const route = routes.find(r => r.match(method, path))
    return new Response(JSON.stringify(route ? route.body : {}), { status: route ? route.status : 200 })
  }) as unknown as typeof fetch
})
afterEach(() => { globalThis.fetch = realFetch })

const okRoute = (match: (method: string, path: string) => boolean, body: unknown) => routes.push({ match, status: 200, body })
const statusRoute = (match: (method: string, path: string) => boolean, status: number, body: unknown = {}) => routes.push({ match, status, body })

// ─── Fixtures ────────────────────────────────────────────────────────────────

const CONNECTION: Row = {
  id: 'gsc-1', org_id: 'org-1', repo_owner: 'acme', repo_name: 'workflows',
  branch: 'main', directory: 'laylaflow-workflows', credential_id: 'cred-1',
}
const PROJECT = { id: 'p1', org_id: 'org-1' }
const OTHER_PROJECT = { id: 'p-foreign', org_id: 'org-2' }
const CREDENTIAL = { id: 'cred-1', project_id: 'p1', is_valid: true, integration_id: 'github', encrypted_data: encryptCredential({ accessToken: 'gh-token' }) }

const VALID_DEFINITION = (_name = 'Synced Flow') => ({
  nodes: [
    { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
    { id: 'js', type: 'javascript', position: { x: 100, y: 0 }, data: { label: 'Compute', code: 'return 1' } },
  ],
  edges: [{ id: 'e1', source: 'trigger', target: 'js' }],
  variables: [],
})

const WORKFLOW = (overrides: Row = {}): Row => ({
  id: 'wf-1', name: 'Synced Flow', description: 'first', version: 3,
  definition: VALID_DEFINITION(), project_id: 'p1', is_valid: true, created_at: '2024-01-01T00:00:00Z', ...overrides,
})

function stubConnectionAndCredentials(): void {
  okRoute((m, p) => m === 'GET' && p.startsWith('/repos/acme/workflows/git/ref/heads/main'), { object: { sha: 'c0' } })
  okRoute((m, p) => m === 'GET' && p === '/repos/acme/workflows/git/commits/c0', { tree: 't0' })
  okRoute((m, p) => m === 'POST' && p === '/repos/acme/workflows/git/blobs', { sha: 'blob-new' })
  okRoute((m, p) => m === 'POST' && p === '/repos/acme/workflows/git/trees', { sha: 'tree-new' })
  okRoute((m, p) => m === 'POST' && p === '/repos/acme/workflows/git/commits', { sha: 'c1' })
  okRoute((m, p) => m === 'PATCH' && p === '/repos/acme/workflows/git/refs/heads/main', { object: { sha: 'c1' } })
}

function baseTables(): Record<string, Row[]> {
  return {
    git_sync_connections: [{ ...CONNECTION }],
    credentials: [{ ...CREDENTIAL }],
    projects: [{ ...PROJECT }],
    workflows: [],
    workflow_versions: [],
    git_sync_runs: [],
  }
}

// ─── Validation ──────────────────────────────────────────────────────────────

describe('validateGitSyncTarget', () => {
  it('accepts well-formed coordinates', () => {
    expect(validateGitSyncTarget({ repoOwner: 'acme-org', repoName: 'repo.name', branch: 'release/1.0', directory: 'laylaflow/workflows' }).ok).toBe(true)
  })

  it('rejects traversal and malformed values', () => {
    expect(validateGitSyncTarget({ repoOwner: '../etc', repoName: 'repo', branch: 'main', directory: 'x' }).ok).toBe(false)
    expect(validateGitSyncTarget({ repoOwner: 'acme', repoName: 'repo.git', branch: 'main', directory: 'x' }).ok).toBe(false)
    expect(validateGitSyncTarget({ repoOwner: 'acme', repoName: 'repo', branch: 'main', directory: 'a/../b' }).ok).toBe(false)
    expect(validateGitSyncTarget({ repoOwner: 'acme', repoName: 'repo', branch: 'main', directory: './rel' }).ok).toBe(false)
    expect(validateGitSyncTarget({ repoOwner: 'acme', repoName: 'repo', branch: 'main', directory: 'bad//double' }).ok).toBe(false)
    expect(validateGitSyncTarget({ repoOwner: 'acme', repoName: 'repo', branch: 'bad branch', directory: 'x' }).ok).toBe(false)
    expect(validateGitSyncTarget({ repoOwner: 'acme', repoName: 'repo', branch: 'main', directory: '' }).ok).toBe(false)
  })
})

describe('export file format', () => {
  it('slugs names into repo paths', () => {
    expect(gitSyncFilePath('laylaflow-workflows', 'Daily Invoice Sync!')).toBe('laylaflow-workflows/daily-invoice-sync.json')
  })

  it('builds the portable v1 file without secrets', () => {
    const raw = buildWorkflowExportFile({ id: 'wf-1', name: 'Synced Flow', description: 'd', version: 3, definition: VALID_DEFINITION() }, { instance: 'laylaflow', exportedBy: 'user-1' })
    const doc = JSON.parse(raw)
    expect(doc.format).toBe('laylaflow-workflow')
    expect(doc.version).toBe(1)
    expect(doc.workflow.name).toBe('Synced Flow')
    expect(doc.workflow.definition.nodes.length).toBe(2)
    expect(JSON.stringify(doc)).not.toContain('gh-token')
  })
})

// ─── Export ──────────────────────────────────────────────────────────────────

describe('exportWorkflowsToGit', () => {
  it('commits blobs, tree, commit and ref update in order and records a success run', async () => {
    const db = makeDb({ ...baseTables(), workflows: [WORKFLOW()] })
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc
    stubConnectionAndCredentials()

    const result = await exportWorkflowsToGit({ orgId: 'org-1', userId: 'user-1', connectionId: 'gsc-1' })
    expect(result.ok).toBe(true)
    expect(result.workflowCount).toBe(1)
    expect(result.commitSha).toBe('c1')

    const methods = calls.map(c => c.method)
    // listExistingTreePaths (ref + recursive tree) → commitFiles (ref, head commit, blob, tree, commit, ref update)
    expect(methods).toEqual(['GET', 'GET', 'GET', 'GET', 'POST', 'POST', 'POST', 'PATCH'])
    const treeCall = calls.find(c => c.method === 'POST' && c.path === '/repos/acme/workflows/git/trees')
    expect(treeCall?.body.base_tree).toBe('t0')
    expect(treeCall?.body.tree[0].path).toBe('laylaflow-workflows/synced-flow.json')
    expect(treeCall?.body.tree[0].sha).toBe('blob-new')
    const commitCall = calls.find(c => c.method === 'POST' && c.path === '/repos/acme/workflows/git/commits')
    expect(commitCall?.body.parents).toEqual(['c0'])
    expect(commitCall?.body.tree).toBe('tree-new')
    const patchCall = calls.find(c => c.method === 'PATCH')
    expect(patchCall?.body).toEqual({ sha: 'c1', force: false })

    expect(db.rpcCalls).toEqual([])

    // Runs table got the audit row (read through the same stub).
    const runs = db.tables.git_sync_runs
    expect(runs.length).toBe(1)
    expect(runs[0].status).toBe('success')
    expect(runs[0].direction).toBe('export')
    expect(runs[0].workflow_count).toBe(1)
    expect(runs[0].commit_sha).toBe('c1')
  })

  it('excludes workflows outside the organization and honors selection', async () => {
    const db = makeDb({
      ...baseTables(),
      projects: [{ ...PROJECT }, { ...OTHER_PROJECT }],
      workflows: [WORKFLOW(), WORKFLOW({ id: 'wf-foreign', name: 'Foreign Flow', project_id: 'p-foreign' })],
    })
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc
    stubConnectionAndCredentials()

    const result = await exportWorkflowsToGit({ orgId: 'org-1', userId: 'user-1', connectionId: 'gsc-1', workflowIds: ['wf-1'] })
    expect(result.ok).toBe(true)
    expect(result.workflowCount).toBe(1)
    const blobCall = calls.find(c => c.method === 'POST' && c.path === '/repos/acme/workflows/git/blobs')
    expect(String(blobCall?.body.content)).not.toContain('Foreign Flow')
  })

  it('reports a missing branch and records the failed run', async () => {
    const db = makeDb({ ...baseTables(), workflows: [WORKFLOW()] })
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc
    statusRoute((m, p) => m === 'GET' && p.includes('/git/ref/heads/main'), 404, { message: 'Not Found' })

    const result = await exportWorkflowsToGit({ orgId: 'org-1', userId: 'user-1', connectionId: 'gsc-1' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("Branch 'main' does not exist")
    const runs = db.tables.git_sync_runs
    expect(runs.length).toBe(1)
    expect(runs[0].status).toBe('failed')
    expect(runs[0].error).toContain('does not exist')
  })

  it('retries once when the ref moved underneath the commit', async () => {
    const db = makeDb({ ...baseTables(), workflows: [WORKFLOW()] })
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc
    okRoute((m, p) => m === 'GET' && p.startsWith('/repos/acme/workflows/git/ref/heads/main'), { object: { sha: 'c0' } })
    okRoute((m, p) => m === 'GET' && p === '/repos/acme/workflows/git/commits/c0', { tree: 't0' })
    okRoute((m, p) => m === 'POST' && p === '/repos/acme/workflows/git/blobs', { sha: 'blob-new' })
    okRoute((m, p) => m === 'POST' && p === '/repos/acme/workflows/git/trees', { sha: 'tree-new' })
    okRoute((m, p) => m === 'POST' && p === '/repos/acme/workflows/git/commits', { sha: 'c1' })
    let patchCount = 0
    routes.push({
      match: (m, p) => m === 'PATCH' && p === '/repos/acme/workflows/git/refs/heads/main',
      status: 0, body: {},
    })
    // Replace the canned route with behavior: 409 first, then success.
    routes.pop()
    const realFetchSaved = globalThis.fetch
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const method = String(init?.method ?? 'GET').toUpperCase()
      const path = String(url).replace(/^https?:\/\/[^/]+/, '')
      let body: unknown = null
      try { body = typeof init?.body === 'string' ? JSON.parse(init.body) : null } catch { body = null }
      calls.push({ method, path, body })
      if (method === 'PATCH' && path === '/repos/acme/workflows/git/refs/heads/main') {
        patchCount++
        return new Response(JSON.stringify({}), { status: patchCount === 1 ? 409 : 200 })
      }
      const route = routes.find(r => r.match(method, path))
      return new Response(JSON.stringify(route ? route.body : {}), { status: route ? route.status : 200 })
    }) as unknown as typeof fetch

    const result = await exportWorkflowsToGit({ orgId: 'org-1', userId: 'user-1', connectionId: 'gsc-1' })
    globalThis.fetch = realFetchSaved
    expect(result.ok).toBe(true)
    expect(patchCount).toBe(2)
    expect(calls.filter(c => c.method === 'PATCH').length).toBe(2)
  })

  it('deletes renamed workflow files in the same commit', async () => {
    const db = makeDb({ ...baseTables(), workflows: [WORKFLOW({ name: 'Renamed Flow' })] })
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc
    stubConnectionAndCredentials()
    okRoute((m, p) => m === 'GET' && p.includes('recursive=1'), {
      tree: [
        { path: 'laylaflow-workflows/synced-flow.json', type: 'blob', sha: 'bold' },
        { path: 'laylaflow-workflows/old-name.json', type: 'blob', sha: 'bold2' },
        { path: 'other/keep.json', type: 'blob', sha: 'other' },
      ],
      truncated: false,
    })

    const result = await exportWorkflowsToGit({ orgId: 'org-1', userId: 'user-1', connectionId: 'gsc-1' })
    expect(result.ok).toBe(true)
    const treeCall = calls.find(c => c.method === 'POST' && c.path === '/repos/acme/workflows/git/trees')
    const paths = (treeCall?.body.tree as Row[]).map(e => e.path)
    expect(paths).toContain('laylaflow-workflows/renamed-flow.json')
    const deletion = (treeCall?.body.tree as Row[]).find(e => e.path === 'laylaflow-workflows/old-name.json')
    expect(deletion?.sha).toBeNull()
    expect(paths).not.toContain('other/keep.json')
  })

  it('an export is limited to this organization before the row limit, so other tenants cannot crowd it out', async () => {
    const others = Array.from({ length: 250 }, (_, i) => WORKFLOW({ id: `other-${i}`, name: `Other ${i}`, project_id: 'p-other', created_at: '2025-01-01T00:00:00Z' }))
    const db = makeDb({ ...baseTables(), workflows: [...others, WORKFLOW()] })
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc
    stubConnectionAndCredentials()
    okRoute((m, p) => m === 'GET' && p.includes('recursive=1'), { tree: [{ path: 'laylaflow-workflows/synced-flow.json', type: 'blob', sha: 'bold' }], truncated: false })
    const result = await exportWorkflowsToGit({ orgId: 'org-1', userId: 'user-1', connectionId: 'gsc-1' })
    expect(result.ok).toBe(true)
    expect(result.workflowCount).toBe(1)
    const treeCall = calls.find(c => c.method === 'POST' && c.path === '/repos/acme/workflows/git/trees')
    const entries = treeCall?.body.tree as Row[]
    expect(entries.map(e => e.path)).toEqual(['laylaflow-workflows/synced-flow.json'])
  })

  it('an export of chosen workflows never deletes the files of the others', async () => {
    const db = makeDb({ ...baseTables(), workflows: [WORKFLOW()] })
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc
    stubConnectionAndCredentials()
    okRoute((m, p) => m === 'GET' && p.includes('recursive=1'), {
      tree: [
        { path: 'laylaflow-workflows/synced-flow.json', type: 'blob', sha: 'bold' },
        { path: 'laylaflow-workflows/other-flow.json', type: 'blob', sha: 'bold2' },
      ],
      truncated: false,
    })

    const result = await exportWorkflowsToGit({ orgId: 'org-1', userId: 'user-1', connectionId: 'gsc-1', workflowIds: ['wf-1'] })
    expect(result.ok).toBe(true)
    const treeCall = calls.find(c => c.method === 'POST' && c.path === '/repos/acme/workflows/git/trees')
    const entries = treeCall?.body.tree as Row[]
    expect(entries.some(e => e.sha === null)).toBe(false)
    expect(entries.map(e => e.path)).toContain('laylaflow-workflows/synced-flow.json')
  })

  it('fails cleanly when the credential has no token', async () => {
    const db = makeDb({ ...baseTables(), workflows: [WORKFLOW()], credentials: [{ ...CREDENTIAL, encrypted_data: encryptCredential({}) }] })
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc

    const result = await exportWorkflowsToGit({ orgId: 'org-1', userId: 'user-1', connectionId: 'gsc-1' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('no GitHub token')
  })

  it('refuses credentials that belong to another organization', async () => {
    const db = makeDb({ ...baseTables(), credentials: [{ ...CREDENTIAL, project_id: 'p-foreign' }] })
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc

    const result = await exportWorkflowsToGit({ orgId: 'org-1', userId: 'user-1', connectionId: 'gsc-1' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('another organization')
  })
})

// ─── Import ──────────────────────────────────────────────────────────────────

function importDoc(name: string, definition: unknown, extra: Row = {}): string {
  return JSON.stringify({ format: 'laylaflow-workflow', version: 1, exportedAt: new Date().toISOString(), workflow: { name, description: 'from git', version: 1, definition }, credentials: [], source: {}, ...extra })
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')

function stubImportRepo(files: Array<{ name: string; sha: string; content: string }>, treeTruncated = false): void {
  okRoute((m, p) => m === 'GET' && p.startsWith('/repos/acme/workflows/git/ref/heads/main'), { object: { sha: 'c0' } })
  okRoute((m, p) => m === 'GET' && p.includes('/git/trees/c0?recursive=1'), {
    tree: files.map(f => ({ path: `laylaflow-workflows/${f.name}`, type: 'blob', sha: f.sha })),
    truncated: treeTruncated,
  })
  for (const f of files) {
    okRoute((m, p) => m === 'GET' && p === `/repos/acme/workflows/git/blobs/${f.sha}`, { content: b64(f.content), encoding: 'base64' })
  }
}

describe('planImportFromGit', () => {
  it('plans creates and updates for valid files and flags invalid ones', async () => {
    const db = makeDb({ ...baseTables(), workflows: [WORKFLOW({ name: 'Existing Flow' })] })
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc
    stubImportRepo([
      { name: 'new-flow.json', sha: 'b1', content: importDoc('New Flow', VALID_DEFINITION('New Flow')) },
      { name: 'existing-flow.json', sha: 'b2', content: importDoc('Existing Flow', VALID_DEFINITION('Existing Flow')) },
      { name: 'broken.json', sha: 'b3', content: 'this is not json' },
      { name: 'ghost.json', sha: 'b4', content: importDoc('Ghost Flow', { nodes: [{ id: 'g', type: 'ghost_executor', position: { x: 0, y: 0 }, data: {} }], edges: [], variables: [] }) },
    ])

    const plan = await planImportFromGit({ orgId: 'org-1', connectionId: 'gsc-1' })
    expect(plan.ok).toBe(true)
    // Unknown node types never even parse (zod enum), so they surface as
    // issues rather than invalid entries.
    expect(plan.entries.length).toBe(2)
    const newEntry = plan.entries.find(e => e.name === 'New Flow')
    expect(newEntry?.action).toBe('create')
    expect(newEntry?.isValid).toBe(true)
    const existingEntry = plan.entries.find(e => e.name === 'Existing Flow')
    expect(existingEntry?.action).toBe('update')
    expect(existingEntry?.existingWorkflowId).toBe('wf-1')
    expect(plan.issues.some(i => i.path.endsWith('broken.json'))).toBe(true)
    expect(plan.issues.some(i => i.path.endsWith('ghost.json'))).toBe(true)
    expect(plan.skipped).toBe(2)
    // Planning never writes.
    expect(db.tables.git_sync_runs.length).toBe(0)
    expect((db as any).rpcCalls.length).toBe(0)
  })

  it('does not treat a same-name workflow from another org as an update target', async () => {
    const db = makeDb({ ...baseTables(), projects: [{ ...PROJECT }, { ...OTHER_PROJECT }], workflows: [WORKFLOW({ name: 'Shared Name', project_id: 'p-foreign' })] })
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc
    stubImportRepo([{ name: 'shared-name.json', sha: 'b1', content: importDoc('Shared Name', VALID_DEFINITION('Shared Name')) }])

    const plan = await planImportFromGit({ orgId: 'org-1', connectionId: 'gsc-1' })
    expect(plan.ok).toBe(true)
    expect(plan.entries[0].action).toBe('create')
    expect(plan.entries[0].existingWorkflowId).toBeUndefined()
  })

  it('fails when the branch is missing', async () => {
    const db = makeDb(baseTables())
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc
    statusRoute((m, p) => m === 'GET' && p.includes('/git/ref/heads/main'), 404, { message: 'Not Found' })

    const plan = await planImportFromGit({ orgId: 'org-1', connectionId: 'gsc-1' })
    expect(plan.ok).toBe(false)
    expect(plan.error).toContain("Branch 'main' does not exist")
  })
})

describe('importWorkflowsFromGit', () => {
  it('creates new workflows through the atomic RPC and records the run', async () => {
    const tables: Record<string, Row[]> = baseTables()
    const db = makeDb(tables, { onCreateWorkflow: args => { (tables.workflows as Row[]).push({ id: args.p_workflow_id, name: args.p_name, version: 1, project_id: args.p_project_id }) } })
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc
    stubImportRepo([{ name: 'new-flow.json', sha: 'b1', content: importDoc('New Flow', VALID_DEFINITION('New Flow')) }])

    const result = await importWorkflowsFromGit({ orgId: 'org-1', userId: 'user-1', connectionId: 'gsc-1', defaultProjectId: 'p1' })
    expect(result.ok).toBe(true)
    expect(result.created).toEqual(['New Flow'])
    expect(result.updated).toEqual([])
    expect(db.rpcCalls.length).toBe(1)
    expect(db.rpcCalls[0].name).toBe('create_workflow_with_version')
    expect(db.rpcCalls[0].args.p_name).toBe('New Flow')
    expect(db.rpcCalls[0].args.p_project_id).toBe('p1')
    const runs = db.tables.git_sync_runs
    expect(runs.length).toBe(1)
    expect(runs[0].direction).toBe('import')
    expect(runs[0].status).toBe('success')
    expect(runs[0].workflow_count).toBe(1)
  })

  it('assistant imports never replace a workflow that is switched on, and do replace a switched-off one', async () => {
    const run = async (isActive: boolean) => {
      const db = makeDb(baseTables())
      ;(supabaseAdmin as any).from = db.from
      ;(supabaseAdmin as any).rpc = db.rpc
      ;(db.tables.workflows as Row[]).push({ ...WORKFLOW({ name: 'Existing Flow', is_active: isActive }) })
      stubImportRepo([{ name: 'existing-flow.json', sha: 'b1', content: importDoc('Existing Flow', VALID_DEFINITION('Existing Flow')) }])
      const result = await importWorkflowsFromGit({ orgId: 'org-1', userId: 'user-1', connectionId: 'gsc-1', defaultProjectId: 'p1', onlyInactive: true })
      return { result, db }
    }
    const live = await run(true)
    expect(live.result.updated).toEqual([])
    expect(live.result.failed[0].error).toContain('switched on')
    expect(live.db.tables.workflows[0].version).toBe(3)
    expect(live.db.tables.workflow_versions.length).toBe(0)
    const draft = await run(false)
    expect(draft.result.updated).toEqual(['Existing Flow'])
    expect(draft.db.tables.workflows[0].version).toBe(4)
  })

  it('only the chosen files are imported', async () => {
    const tables: Record<string, Row[]> = baseTables()
    const db = makeDb(tables, { onCreateWorkflow: args => { (tables.workflows as Row[]).push({ id: args.p_workflow_id, name: args.p_name, version: 1, project_id: args.p_project_id }) } })
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc
    stubImportRepo([
      { name: 'one.json', sha: 'b1', content: importDoc('One', VALID_DEFINITION('One')) },
      { name: 'two.json', sha: 'b2', content: importDoc('Two', VALID_DEFINITION('Two')) },
    ])
    const plan = await planImportFromGit({ orgId: 'org-1', connectionId: 'gsc-1' })
    const onlyTwo = plan.entries.find(e => e.name === 'Two')!.path
    const result = await importWorkflowsFromGit({ orgId: 'org-1', userId: 'user-1', connectionId: 'gsc-1', defaultProjectId: 'p1', onlyPaths: [onlyTwo] })
    expect(result.created).toEqual(['Two'])
  })

  it('updates existing workflows with a new version row', async () => {
    const db = makeDb(baseTables())
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc
    ;(db.tables.workflows as Row[]).push({ ...WORKFLOW({ name: 'Existing Flow' }) })
    stubImportRepo([{ name: 'existing-flow.json', sha: 'b1', content: importDoc('Existing Flow', VALID_DEFINITION('Existing Flow')) }])

    const result = await importWorkflowsFromGit({ orgId: 'org-1', userId: 'user-1', connectionId: 'gsc-1', defaultProjectId: 'p1' })
    expect(result.ok).toBe(true)
    expect(result.updated).toEqual(['Existing Flow'])
    expect(result.created).toEqual([])
    const workflows = db.tables.workflows
    expect(workflows[0].version).toBe(4)
    expect(workflows[0].definition.nodes.length).toBe(2)
    const versions = db.tables.workflow_versions
    expect(versions.length).toBe(1)
    expect(versions[0].version).toBe(4)
    expect(versions[0].workflow_id).toBe('wf-1')
    expect(db.rpcCalls.length).toBe(0)
  })

  it('never applies workflows that failed strict validation', async () => {
    const db = makeDb(baseTables())
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc
    // Parses with draft-mode warnings (missing URL), but fails the strict DAG
    // rules the apply step enforces.
    stubImportRepo([{ name: 'no-url.json', sha: 'b1', content: importDoc('No URL Flow', {
      nodes: [
        { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
        { id: 'http', type: 'http_request', position: { x: 100, y: 0 }, data: {} },
      ],
      edges: [{ id: 'e1', source: 'trigger', target: 'http' }],
      variables: [],
    }) }])

    const result = await importWorkflowsFromGit({ orgId: 'org-1', userId: 'user-1', connectionId: 'gsc-1', defaultProjectId: 'p1' })
    expect(result.ok).toBe(false)
    expect(result.created).toEqual([])
    expect(result.failed[0].error).toContain('requires a URL')
    expect(db.tables.git_sync_runs[0].status).toBe('failed')
    expect(db.rpcCalls.length).toBe(0)
  })

  it('rejects a target project outside the organization before any GitHub call', async () => {
    const db = makeDb({ ...baseTables(), projects: [{ ...PROJECT }, { ...OTHER_PROJECT }] })
    ;(supabaseAdmin as any).from = db.from
    ;(supabaseAdmin as any).rpc = db.rpc

    const result = await importWorkflowsFromGit({ orgId: 'org-1', userId: 'user-1', connectionId: 'gsc-1', defaultProjectId: 'p-foreign' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('Target project')
    expect(calls.length).toBe(0)
    expect(db.rpcCalls.length).toBe(0)
  })
})
