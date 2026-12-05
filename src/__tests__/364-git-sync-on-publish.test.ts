import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { syncPublishedWorkflowToGit, GIT_PUBLISH_RATE_PER_HOUR, type PublishSyncDeps } from '@/services/git-sync-on-publish'

function make(over: Partial<PublishSyncDeps> = {}) {
  const calls: string[] = []
  const deps: PublishSyncDeps = {
    async getAutoConnection() { return { id: 'gc1' } },
    async checkRate(k, l) { calls.push(`rate:${k}:${l}`); return true },
    async exportOne(p) { calls.push(`export:${p.workflowId}:${p.connectionId}:${p.userId}`); return { ok: true } },
    ...over,
  }
  return { deps, calls }
}
const params = { orgId: 'o1', workflowId: 'wf-1', publishedBy: 'u1' }

describe('Git Sync on publish', () => {
  test('commits only the published workflow when the organization turned it on', async () => {
    const m = make()
    expect(await syncPublishedWorkflowToGit(params, m.deps)).toBe('synced')
    expect(m.calls).toEqual([`rate:git-publish:o1:${GIT_PUBLISH_RATE_PER_HOUR}`, 'export:wf-1:gc1:u1'])
  })
  test('does nothing when off or not connected', async () => {
    const m = make({ async getAutoConnection() { return null } })
    expect(await syncPublishedWorkflowToGit(params, m.deps)).toBe('skipped')
    expect(m.calls).toEqual([])
  })
  test('rate limited, failed export and thrown errors never reach the publish', async () => {
    expect(await syncPublishedWorkflowToGit(params, make({ async checkRate() { return false } }).deps)).toBe('rate_limited')
    expect(await syncPublishedWorkflowToGit(params, make({ async exportOne() { return { ok: false, error: 'x' } } }).deps)).toBe('failed')
    expect(await syncPublishedWorkflowToGit(params, make({ async exportOne() { throw new Error('boom') } }).deps)).toBe('failed')
    expect(await syncPublishedWorkflowToGit(params, make({ async getAutoConnection() { throw new Error('db down') } }).deps)).toBe('failed')
  })
  test('every publish path goes through the hook, which is not awaited and is off by default', () => {
    const emitter = readFileSync('src/services/event-emitter.ts', 'utf8')
    expect(emitter).toContain("void import('./git-sync-on-publish')")
    const migration = readFileSync('supabase/migrations/0224_git_sync_auto_export.sql', 'utf8')
    expect(migration).toContain('boolean not null default false')
    const route = readFileSync('src/app/api/v1/git-sync/route.ts', 'utf8')
    expect(route).toContain("typeof body.autoExportOnPublish === 'boolean'")
    // The update route announces through the shared publish service (which
    // calls emitWorkflowPublished); the MCP build tools emit directly. The
    // hook lives inside emitWorkflowPublished, so every publish path above
    // reaches it.
    expect(readFileSync('src/app/api/v1/workflows/[id]/route.ts', 'utf8')).toContain('announceWorkflowPublished')
    for (const file of ['src/services/workflow-publish.ts', 'src/services/mcp-build-write-tools.ts']) {
      expect(readFileSync(file, 'utf8')).toContain('emitWorkflowPublished')
    }
  })
})
