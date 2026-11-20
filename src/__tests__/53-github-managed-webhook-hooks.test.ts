import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import {
  createGitHubWebhookSubscription,
  deleteGitHubWebhookSubscription,
  getGitHubWebhookSubscription,
  updateGitHubWebhookSubscription,
} from '@/services/github-webhook-subscriptions'

const ROOT = process.cwd()
const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function githubResponse(status: number, data?: Record<string, unknown>) {
  return new Response(data ? JSON.stringify(data) : null, { status, headers: { 'content-type': 'application/json' } })
}

describe('GitHub managed repository webhook hooks', () => {
  test('creates a repository hook with explicit events and a signed HTTPS destination', async () => {
    let request: { url: string; method: string; body: Record<string, unknown>; token: string | null; apiVersion: string | null } | null = null
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      request = {
        url: String(input),
        method: String(init?.method),
        body: JSON.parse(String(init?.body)),
        token: new Headers(init?.headers).get('Authorization'),
        apiVersion: new Headers(init?.headers).get('X-GitHub-Api-Version'),
      }
      return githubResponse(201, {
        id: 12345,
        active: true,
        events: ['push', 'pull_request'],
        config: { url: 'https://flowpilot.example/api/webhooks/repo-events' },
      })
    }) as unknown as typeof fetch

    const result = await createGitHubWebhookSubscription(
      'github_test_token',
      'octocat',
      'hello-world',
      'https://flowpilot.example/api/webhooks/repo-events',
      'a-long-random-hook-secret',
      ['push', 'pull_request', 'push'],
    )
    expect(result).toEqual({ id: 12345, events: ['push', 'pull_request'] })
    expect(request).toMatchObject({
      url: 'https://api.github.com/repos/octocat/hello-world/hooks',
      method: 'POST',
      token: 'Bearer github_test_token',
      apiVersion: '2026-03-10',
      body: {
        name: 'web',
        active: true,
        events: ['push', 'pull_request'],
        config: {
          url: 'https://flowpilot.example/api/webhooks/repo-events',
          content_type: 'json',
          secret: 'a-long-random-hook-secret',
          insecure_ssl: '0',
        },
      },
    })
  })

  test('rejects invalid repository targets, wildcard events, and non-HTTPS destinations before network access', async () => {
    let called = false
    globalThis.fetch = (async () => { called = true; return githubResponse(201, {}) }) as unknown as typeof fetch
    await expect(createGitHubWebhookSubscription('token', 'octocat', 'hello-world', 'http://flowpilot.example/hooks', 'secret', ['push'])).rejects.toThrow()
    await expect(createGitHubWebhookSubscription('token', 'bad/owner', 'hello-world', 'https://flowpilot.example/hooks', 'secret', ['push'])).rejects.toThrow()
    await expect(createGitHubWebhookSubscription('token', 'octocat', 'hello-world', 'https://flowpilot.example/hooks', 'secret', ['*'])).rejects.toThrow()
    await expect(createGitHubWebhookSubscription('token', 'octocat', 'hello-world', 'https://flowpilot.example/hooks', 'secret', [])).rejects.toThrow()
    expect(called).toBe(false)
  })

  test('reads missing remote hooks as absent', async () => {
    globalThis.fetch = (async () => githubResponse(404)) as unknown as typeof fetch
    await expect(getGitHubWebhookSubscription('token', 'octocat', 'hello-world', 12345)).resolves.toBeNull()
  })

  test('deletes already-missing hooks idempotently', async () => {
    globalThis.fetch = (async () => githubResponse(404)) as unknown as typeof fetch
    await expect(deleteGitHubWebhookSubscription('token', 'octocat', 'hello-world', 12345)).resolves.toBeUndefined()
  })

  test('updates the remote hook secret and preserves its delivery configuration', async () => {
    let request: { method: string; body: Record<string, unknown> } | null = null
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      request = { method: String(init?.method), body: JSON.parse(String(init?.body)) }
      return githubResponse(200, { id: 12345 })
    }) as unknown as typeof fetch
    await updateGitHubWebhookSubscription('token', 'octocat', 'hello-world', 12345, {
      secret: 'rotated-secret',
      url: 'https://flowpilot.example/api/webhooks/repo-events',
    })
    expect(request as { method: string; body: Record<string, unknown> } | null).toEqual({
      method: 'PATCH',
      body: {
        config: {
          secret: 'rotated-secret',
          content_type: 'json',
          insecure_ssl: '0',
          url: 'https://flowpilot.example/api/webhooks/repo-events',
        },
      },
    })
  })

  test('create, delete, and secret rotation are wired to the project credential and UI', () => {
    const createRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/route.ts'), 'utf8')
    const deleteRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/route.ts'), 'utf8')
    const syncRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/webhooks/[id]/sync/route.ts'), 'utf8')
    const credentialRoute = fs.readFileSync(path.join(ROOT, 'src/app/api/v1/credentials/[id]/route.ts'), 'utf8')
    const ui = fs.readFileSync(path.join(ROOT, 'src/components/webhooks/webhooks-page.tsx'), 'utf8')
    const migration = fs.readFileSync(path.join(ROOT, 'supabase/migrations/0130_github_managed_webhook_hooks.sql'), 'utf8')
    const validation = fs.readFileSync(path.join(ROOT, 'src/lib/validations.ts'), 'utf8')

    expect(createRoute).toContain(".eq('integration_id', 'github')")
    expect(createRoute).toContain(".eq('auth_type', 'bearer_token')")
    expect(createRoute).toContain('createGitHubWebhookSubscription')
    expect(createRoute).toContain('github_hook_id: githubHookId')
    expect(deleteRoute).toContain('deleteGitHubWebhookSubscription')
    expect(deleteRoute).toContain('updateGitHubWebhookSubscription')
    expect(syncRoute).toContain('getGitHubWebhookSubscription')
    expect(syncRoute).toContain('GITHUB_WEBHOOK_RECONCILIATION_RESTORED')
    expect(syncRoute).toContain('createGitHubWebhookSubscription')
    expect(credentialRoute).toContain('linkedGitHubHooks')
    expect(ui).toContain('GitHub token credential')
    expect(ui).toContain('Repository owner')
    expect(ui).toContain('Repository name')
    expect(ui).toContain('Managed GitHub hook')
    expect(ui).toContain('Check GitHub')
    expect(ui).toContain('Restore GitHub settings')
    expect(migration).toContain('github_hook_id')
    expect(migration).toContain('github_credential_id')
    expect(validation).toContain('no more than 20 GitHub events per endpoint')
  })
})
