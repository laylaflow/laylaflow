import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createGitTools, summarizePlan, type GitToolDeps } from '@/services/mcp-git-tools'
import type { ImportPlan } from '@/services/git-sync'

const plan: ImportPlan = {
  ok: true, skipped: 0, issues: [{ path: 'bad.json', error: 'not json' }],
  entries: [
    { path: 'a.json', name: 'A', action: 'create', isValid: true, validationErrors: [], missingCredentialRefs: [{ id: 'c1', name: 'Slack' }] },
    { path: 'b.json', name: 'B', action: 'update', existingWorkflowId: 'wf-b', existingIsActive: true, isValid: true, validationErrors: [], missingCredentialRefs: [] },
    { path: 'c.json', name: 'C', action: 'update', existingWorkflowId: 'wf-c', existingIsActive: false, isValid: false, validationErrors: ['no trigger'], missingCredentialRefs: [] },
  ],
}

function make(role: string | null = 'owner', connected = true) {
  const calls: string[] = []
  let allowed = true
  const deps: GitToolDeps = {
    async getRole() { return role },
    async getConnection() { return connected ? { id: 'gc1', repo: 'acme/flows', branch: 'main', directory: 'workflows', autoExportOnPublish: true } : null },
    async recentRuns() { return [{ direction: 'export', status: 'success', workflowCount: 2, commitSha: 'abc', error: null, createdAt: 't' }] },
    async projectInOrg(id) { return id === 'p1' },
    async plan() { calls.push('plan'); return plan },
    async exportAll(p) { calls.push(`export:${(p.workflowIds ?? []).join(',')}`); return { ok: true, workflowCount: 2, commitSha: 'sha1' } },
    async importApply(p) { calls.push(`import:${p.projectId}:${(p.onlyPaths ?? []).join(',')}`); return { ok: true, created: ['A'], updated: [], failed: [{ path: 'b.json', error: 'switched on' }], issues: [] } },
    async checkRate() { return allowed },
    async audit(e) { calls.push(`audit:${e.action}`) },
  }
  const tools = createGitTools(deps)
  return { tool: (n: string) => tools.find(t => t.name === n)!, calls, deny() { allowed = false } }
}
const ctx = { orgId: 'o', userId: 'u', apiTokenId: 't', scopes: ['mcp:access', 'workflows:read', 'workflows:write'] }

describe('MCP Git Sync tools', () => {
  test('registered, and the import always protects live workflows', () => {
    expect(readFileSync('src/services/mcp-tools.ts', 'utf8')).toContain('...LAYLAFLOW_MCP_GIT_TOOLS')
    expect(readFileSync('src/services/mcp-git-tools.ts', 'utf8')).toContain('onlyInactive: true')
    const gs = readFileSync('src/services/git-sync.ts', 'utf8')
    expect(gs).toContain('params.onlyInactive && entry.action === \'update\' && entry.existingIsActive !== false')
  })
  test('status shows the link and no token; not connected is explained', async () => {
    const out = (await make().tool('get_git_sync_status').run({}, ctx)).data as any
    expect(out).toMatchObject({ connected: true, repo: 'acme/flows', branch: 'main' })
    expect(JSON.stringify(out)).not.toMatch(/token|credential/i)
    expect(((await make('owner', false).tool('get_git_sync_status').run({}, ctx)).data as any).connected).toBe(false)
  })
  test('preview classifies files and changes nothing', async () => {
    const m = make()
    const out = (await m.tool('preview_git_import').run({}, ctx)).data as any
    expect(out.entries.map((e: any) => e.status)).toEqual(['ready', 'blocked_live', 'invalid'])
    expect(out.counts).toEqual({ ready: 1, blockedLive: 1, invalid: 1, unreadableFiles: 1 })
    expect(out.entries[0].missingAccounts).toEqual(['Slack'])
    expect(m.calls).toEqual(['plan'])
    expect(summarizePlan({ ok: true, entries: [], issues: [], skipped: 0 }).counts.ready).toBe(0)
  })
  test('export and import need owner or admin, a connection, a real project, and are audited', async () => {
    const m = make()
    expect(((await m.tool('export_to_git').run({ workflowIds: ['w1'] }, ctx)).data as any).commitSha).toBe('sha1')
    const imp = (await m.tool('import_from_git').run({ projectId: 'p1', paths: ['a.json'] }, ctx)).data as any
    expect(imp.created).toEqual(['A'])
    expect(imp.blockedOrFailed[0].path).toBe('b.json')
    expect(m.calls).toEqual(['export:w1', 'audit:mcp.git_export', 'import:p1:a.json', 'audit:mcp.git_import'])
    await expect(make('member').tool('export_to_git').run({}, ctx)).rejects.toThrow('owner or admin')
    await expect(make('member').tool('preview_git_import').run({}, ctx)).rejects.toThrow('owner or admin')
    await expect(make('owner', false).tool('import_from_git').run({ projectId: 'p1' }, ctx)).rejects.toThrow('No GitHub repository')
    await expect(m.tool('import_from_git').run({ projectId: 'other' }, ctx)).rejects.toThrow('Project not found')
    await expect(m.tool('import_from_git').run({}, ctx)).rejects.toThrow('projectId')
  })
  test('write rate limit stops runaway commits', async () => {
    const m = make(); m.deny()
    await expect(m.tool('export_to_git').run({}, ctx)).rejects.toThrow('Too many')
    await expect(m.tool('import_from_git').run({ projectId: 'p1' }, ctx)).rejects.toThrow('Too many')
    expect(m.calls).toEqual([])
  })
})
