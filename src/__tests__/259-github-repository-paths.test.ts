import { afterEach, describe, expect, it } from 'bun:test'
import githubConnector from '@/services/connectors/github'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

const ctx = { auth: { type: 'bearer_token' as const, accessToken: 'ghp_test' }, env: {} }

function stubGitHub(payload: unknown = { name: 'file.ts', path: 'src/lib/file.ts', sha: 'abc', encoding: 'base64', content: Buffer.from('ok').toString('base64'), size: 2 }) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return calls
}

describe('GitHub repository target and contents paths', () => {
  it('preserves nested path separators while encoding individual file segments', async () => {
    const calls = stubGitHub()
    const result = await githubConnector.operations.get_file_contents.execute(ctx, {
      owner: 'octocat', repo: 'Spoon-Knife', path: 'src/my file/file.ts', ref: 'feature/test',
    })
    expect(calls[0]?.url).toBe('https://api.github.com/repos/octocat/Spoon-Knife/contents/src/my%20file/file.ts?ref=feature%2Ftest')
    expect(result.data).toMatchObject({ content: 'ok', path: 'src/lib/file.ts' })
  })

  it('rejects traversal and absolute file paths before making a request', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as unknown as typeof fetch
    for (const path of ['/etc/passwd', '../secret', 'src/../secret', 'src//file.ts']) {
      const result = await githubConnector.operations.get_file_contents.execute(ctx, { owner: 'octocat', repo: 'repo', path })
      expect(result.error).toBe('path must be a repository-relative file path')
    }
    expect(called).toBe(false)
  })

  it('rejects invalid repository path components before calling GitHub', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as unknown as typeof fetch
    const result = await githubConnector.operations.create_issue.execute(ctx, {
      owner: 'octocat/attacker', repo: 'repo', title: 'Unsafe path',
    })
    expect(result.error).toBe('owner must be a GitHub user or organization name')
    expect(called).toBe(false)
  })

  it('rejects invalid pull request filters before calling GitHub', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return new Response('{}') }) as unknown as typeof fetch
    const result = await githubConnector.operations.list_prs.execute(ctx, {
      owner: 'octocat', repo: 'repo', state: 'open&per_page=1000',
    })
    expect(result.error).toBe('state must be open, closed, or all')
    expect(called).toBe(false)
  })
})
