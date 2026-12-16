import { claimingLedger } from './external-write-fixture'
import { afterEach, describe, expect, it } from 'bun:test'
import { buildDiffText, createGithubExecutor, parseRepository, readPullNumber, type GithubDeps } from '@/services/github-node'
import githubConnector from '@/services/connectors/github'
import { get, list as listNodeExecutors } from '@/services/node-executor-registry'
import { getNodeRuntimeSupport } from '@/lib/node-config'
import { validateWorkflowDAG } from '@/services/dag-validator'
import { findUnsafeWorkflowRetryNode } from '@/services/execution-retry-policy'
import { runDoctorChecks } from '@/lib/workflow-doctor'
import { SAFE_AGENT_PROPOSAL_OPERATIONS, SAFE_AGENT_READ_OPERATIONS } from '@/services/agent-tool-broker'
import type { WorkflowDefinition } from '@/lib/types'

describe('parseRepository', () => {
  it('accepts owner/repo and github.com links', () => {
    expect(parseRepository('acme/website')).toEqual({ owner: 'acme', repo: 'website' })
    expect(parseRepository(' acme/website.git ')).toEqual({ owner: 'acme', repo: 'website' })
    expect(parseRepository('https://github.com/acme/website')).toEqual({ owner: 'acme', repo: 'website' })
    expect(parseRepository('https://github.com/acme/website/pull/42?x=1#files')).toEqual({ owner: 'acme', repo: 'website', number: 42 })
    expect(parseRepository('https://github.com/acme/website/tree/main/src')).toEqual({ owner: 'acme', repo: 'website' })
  })
  it('rejects anything that could change the API path or host', () => {
    for (const bad of ['', 'acme', 'acme/', '/acme', 'acme/web site', 'acme/../x', 'acme/repo/extra', 'https://evil.example/acme/website', 'http://github.com/acme/website', 'acme/..', '../repo', 5, null, undefined]) {
      expect(parseRepository(bad as unknown)).toBeNull()
    }
  })
  it('reads a pull request number', () => {
    expect(readPullNumber(42)).toBe(42)
    expect(readPullNumber(' #42 ')).toBe(42)
    for (const bad of [0, -1, 1.5, 'x', '', '4 2', null, undefined]) expect(readPullNumber(bad as unknown)).toBeNull()
  })
})

describe('buildDiffText', () => {
  it('writes a header and diff per file, and says when a file has no text diff', () => {
    const { diff, truncated } = buildDiffText([{ filename: 'a.ts', status: 'modified', additions: 2, deletions: 1, patch: '@@ -1 +1 @@' }, { filename: 'img.png', status: 'added', additions: 0, deletions: 0, patch: '' }])
    expect(truncated).toBe(false)
    expect(diff).toContain('--- a.ts (modified, +2 -1)\n@@ -1 +1 @@')
    expect(diff).toContain('img.png (added, +0 -0)\n(no text diff')
  })
  it('cuts very long diffs', () => {
    const { diff, truncated } = buildDiffText(Array.from({ length: 10 }, (_, i) => ({ filename: `f${i}`, patch: 'x'.repeat(20_000) })))
    expect(truncated).toBe(true)
    expect(diff.length).toBeLessThanOrEqual(60_000)
  })
})

type Call = { credentialId: string; operation: string; input: Record<string, unknown>; scope?: Record<string, unknown> }
function fake(result: { data?: unknown; error?: string; code?: string; retryable?: boolean }): { deps: GithubDeps; calls: Call[] } {
  const calls: Call[] = []
  return { calls, deps: { ledger: claimingLedger, run: async (credentialId, operation, input, _s, scope) => { calls.push({ credentialId, operation, input, scope: scope as Record<string, unknown> }); return result as { data: unknown; error?: string; code?: string; retryable?: boolean } } } }
}
const run = (deps: GithubDeps, data: Record<string, unknown>) => createGithubExecutor(deps).execute({ node: { id: 'g', type: 'github', data }, context: {}, orgId: 'org1', projectId: 'p1', executionId: 'run-test', nodeExecutionId: 'node-run-test' })
const base = { credentialId: 'c1', repository: 'acme/website', pullNumber: '7' }

describe('github step', () => {
  it('reads PR files with the credential scope and returns a diff, names and files', async () => {
    const { deps, calls } = fake({ data: { files: [{ filename: 'a.ts', status: 'modified', additions: 1, deletions: 0, patch: '@@' }], truncated: false } })
    const out = await run(deps, base)
    expect(out.error).toBeUndefined()
    expect(out.output).toMatchObject({ count: 1, filenames: ['a.ts'], truncated: false, repository: 'acme/website', number: 7 })
    expect(String(out.output.diff)).toContain('--- a.ts')
    expect(calls[0]).toMatchObject({ credentialId: 'c1', operation: 'list_pr_files', input: { owner: 'acme', repo: 'website', number: 7, max_files: 100 }, scope: { projectId: 'p1', orgId: 'org1', integrationId: 'github', requireValid: true } })
  })
  it('takes the number from a pull request link, and an explicit number wins', async () => {
    const a = fake({ data: { files: [] } })
    await run(a.deps, { credentialId: 'c1', repository: 'https://github.com/acme/website/pull/42' })
    expect(a.calls[0].input.number).toBe(42)
    const b = fake({ data: { files: [] } })
    await run(b.deps, { credentialId: 'c1', repository: 'https://github.com/acme/website/pull/42', pullNumber: 9 })
    expect(b.calls[0].input.number).toBe(9)
  })
  it('caps maxFiles at 300', async () => {
    const { deps, calls } = fake({ data: { files: [] } })
    await run(deps, { ...base, maxFiles: 99999 })
    expect(calls[0].input.max_files).toBe(300)
  })
  it('comments on a pull request and returns the comment id and link', async () => {
    const { deps, calls } = fake({ data: { commentId: 5, url: 'https://github.com/acme/website/pull/7#c5' } })
    const out = await run(deps, { ...base, operation: 'comment_pr', body: ' Looks good ' })
    expect(out.output).toEqual({ commentId: 5, url: 'https://github.com/acme/website/pull/7#c5' })
    expect(calls[0]).toMatchObject({ operation: 'create_pr_comment', input: { owner: 'acme', repo: 'website', number: 7, body: 'Looks good' } })
  })
  it('refuses missing or odd settings before calling GitHub', async () => {
    const { deps, calls } = fake({ data: {} })
    for (const data of [
      { ...base, credentialId: '' }, { ...base, repository: '' }, { ...base, repository: 'acme/../x' }, { ...base, pullNumber: 'abc' },
      { credentialId: 'c1', repository: 'acme/website' }, { ...base, operation: 'comment_pr', body: '  ' }, { ...base, operation: 'delete_repo' },
    ]) expect((await run(deps, data)).error).toBeTruthy()
    expect(calls).toHaveLength(0)
  })
  it('passes provider errors on, and only a retryable read is marked retryable', async () => {
    const out = await run(fake({ error: 'GitHub: Not Found', code: 'X', retryable: false }).deps, base)
    expect(out.error).toMatchObject({ message: 'GitHub: Not Found', code: 'X', retryable: false })
  })
})

describe('github connector operations', () => {
  const realFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = realFetch })
  const ctx = { auth: { accessToken: 'tok' } } as never
  const stub = (responder: (url: string, init?: RequestInit) => Response) => { const urls: string[] = []; globalThis.fetch = (async (u: string | URL, init?: RequestInit) => { urls.push(String(u)); return responder(String(u), init) }) as typeof fetch; return urls }
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  it('lists files across pages up to the limit and shortens long patches', async () => {
    const page = (n: number) => Array.from({ length: 100 }, (_, i) => ({ filename: `f${n}-${i}`, status: 'modified', additions: 1, deletions: 0, changes: 1, patch: i === 0 ? 'x'.repeat(25_000) : '@@' }))
    const urls = stub(u => json(u.includes('page=1') ? page(1) : page(2)))
    const out = await githubConnector.operations.list_pr_files.execute(ctx, { owner: 'acme', repo: 'website', number: 7, max_files: 150 })
    const data = out.data as { files: Array<Record<string, unknown>>; count: number; truncated: boolean }
    expect(data.count).toBe(150)
    expect(data.truncated).toBe(true)
    expect(String(data.files[0].patch).length).toBe(20_000)
    expect(data.files[0].patchTruncated).toBe(true)
    expect(urls[0]).toBe('https://api.github.com/repos/acme/website/pulls/7/files?per_page=100&page=1')
  })
  it('a short last page is not truncated', async () => {
    stub(() => json([{ filename: 'a', patch: '@@' }, { filename: 'b' }]))
    const out = await githubConnector.operations.list_pr_files.execute(ctx, { owner: 'acme', repo: 'website', number: 7 })
    expect(out.data).toMatchObject({ count: 2, truncated: false })
  })
  it('turns GitHub errors into plain messages', async () => {
    stub(() => json({ message: 'Not Found' }, 404))
    expect((await githubConnector.operations.list_pr_files.execute(ctx, { owner: 'acme', repo: 'website', number: 7 })).error).toBe('GitHub: Not Found')
    expect((await githubConnector.operations.create_pr_comment.execute(ctx, { owner: 'acme', repo: 'website', number: 7, body: 'hi' })).error).toBe('GitHub: Not Found')
  })
  it('posts the comment to the issue comments endpoint', async () => {
    let seen: { url: string; body: unknown } | null = null
    stub((u, init) => { seen = { url: u, body: JSON.parse(String(init?.body)) }; return json({ id: 9, html_url: 'https://github.com/acme/website/pull/7#issuecomment-9' }, 201) })
    const out = await githubConnector.operations.create_pr_comment.execute(ctx, { owner: 'acme', repo: 'website', number: 7, body: 'hello' })
    expect(out.data).toEqual({ commentId: 9, url: 'https://github.com/acme/website/pull/7#issuecomment-9' })
    expect(seen as { url: string; body: unknown } | null).toEqual({ url: 'https://api.github.com/repos/acme/website/issues/7/comments', body: { body: 'hello' } })
  })
  it('never calls GitHub for a bad owner, repo, number or empty comment', async () => {
    const urls = stub(() => json({}))
    for (const input of [{ owner: '../x', repo: 'r', number: 1 }, { owner: 'o', repo: 'a/b', number: 1 }, { owner: 'o', repo: '..', number: 1 }, { owner: 'o', repo: 'r', number: 0 }, { owner: 'o', repo: 'r', number: '1/../2' }]) {
      expect((await githubConnector.operations.list_pr_files.execute(ctx, input)).error).toBeTruthy()
      expect((await githubConnector.operations.create_pr_comment.execute(ctx, { ...input, body: 'x' })).error).toBeTruthy()
    }
    expect((await githubConnector.operations.create_pr_comment.execute(ctx, { owner: 'o', repo: 'r', number: 1, body: '  ' })).error).toBeTruthy()
    expect(urls).toHaveLength(0)
  })
  it('agents are not given the new operations', () => {
    for (const op of ['list_pr_files', 'create_pr_comment']) {
      expect(SAFE_AGENT_READ_OPERATIONS.github).not.toContain(op)
      expect(SAFE_AGENT_PROPOSAL_OPERATIONS.github).not.toContain(op)
    }
  })
})

const wf = (data: Record<string, unknown>, withApproval = false): WorkflowDefinition => ({
  nodes: [
    { id: 't', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
    ...(withApproval ? [{ id: 'ap', type: 'human_approval', position: { x: 1, y: 0 }, data: { approvers: ['a'] } }] : []),
    { id: 'g', type: 'github', position: { x: 2, y: 0 }, data },
  ],
  edges: withApproval ? [{ id: 'e1', source: 't', target: 'ap' }, { id: 'e2', source: 'ap', target: 'g', sourceHandle: 'approved' }] : [{ id: 'e1', source: 't', target: 'g' }],
  variables: [],
}) as WorkflowDefinition

describe('github step wiring', () => {
  it('is registered as a real executor', () => {
    expect(listNodeExecutors().map(e => e.type)).toContain('github')
    expect(get('github')).toBeDefined()
    expect(getNodeRuntimeSupport('github')).toBe('executor')
  })
  it('validation asks for a connection, repository and comment text', () => {
    expect(validateWorkflowDAG(wf({ operation: 'read_pr_files', credentialId: 'c', repository: 'a/b' })).errors).toEqual([])
    const text = validateWorkflowDAG(wf({ operation: 'comment_pr' })).errors.join(' ')
    expect(text).toContain('GitHub connection')
    expect(text).toContain('repository')
    expect(text).toContain('comment text')
    expect(validateWorkflowDAG(wf({ operation: 'merge', credentialId: 'c', repository: 'a/b' })).errors.join(' ')).toContain('must read pull request files or comment')
  })
  it('a finished comment blocks automatic retry, a read does not', () => {
    const done = (operation: string) => [{ status: 'success', node_type: 'github', input: { operation } }] as never
    expect(findUnsafeWorkflowRetryNode(done('comment_pr'))).toBeDefined()
    expect(findUnsafeWorkflowRetryNode(done('read_pr_files'))).toBeUndefined()
  })
  it('the doctor asks for an approval before a comment, not before a read', () => {
    const ids = (d: WorkflowDefinition) => runDoctorChecks(d).map(f => f.id)
    expect(ids(wf({ operation: 'comment_pr' }))).toContain('missing-approval-g')
    expect(ids(wf({ operation: 'read_pr_files' }))).not.toContain('missing-approval-g')
    expect(ids(wf({ operation: 'comment_pr' }, true))).not.toContain('missing-approval-g')
  })
})

describe('Security pre-flight template uses the GitHub step', () => {
  it('reads through a connection and comments only after the approval', async () => {
    const { WORKFLOW_TEMPLATES } = await import('@/lib/workflow-templates')
    const t = WORKFLOW_TEMPLATES.find(x => x.id === 'security-preflight-monitor')!
    const files = t.definition.nodes.find(n => n.id === 'files')!
    const comment = t.definition.nodes.find(n => n.id === 'comment')!
    expect(files.type).toBe('github')
    expect(files.data).toMatchObject({ operation: 'read_pr_files', credentialId: '' })
    expect(comment.data).toMatchObject({ operation: 'comment_pr', credentialId: '' })
    expect(t.definition.edges.some(e => e.source === 'approval' && e.target === 'comment')).toBe(true)
    expect(t.definition.edges.some(e => e.target === 'comment' && e.source !== 'approval')).toBe(false)
    expect(JSON.stringify(t.definition)).not.toContain('api.github.com')
    const { templateSetup } = await import('@/lib/template-insert')
    expect(templateSetup(t.definition).find(i => i.kind === 'github')?.nodeIds.sort()).toEqual(['comment', 'files'])
  })
})
