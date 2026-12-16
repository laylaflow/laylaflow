import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { stageEphemeralMediaSource, _resetEphemeralMediaLifecycleForTesting } from '@/services/ephemeral-media'
import { createIntegrationActionExecutor } from '@/services/node-executors/integration-action'
import { claimingLedger } from './external-write-fixture'
import type { NodeExecutorInput } from '@/services/node-executors/types'

const envKeys = ['R2_ENDPOINT', 'R2_ACCESS_KEY', 'R2_SECRET_KEY', 'R2_BUCKET_NAME', 'R2_PUBLIC_BASE_URL'] as const
const originalEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]))
const originalFetch = globalThis.fetch
let requests: Array<{ url: string; method: string; body: string; headers: Headers }> = []

beforeEach(() => {
  process.env.R2_ENDPOINT = 'https://account-id.r2.cloudflarestorage.com'
  process.env.R2_ACCESS_KEY = 'test-access-key'
  process.env.R2_SECRET_KEY = 'test-secret-key'
  process.env.R2_BUCKET_NAME = 'laylaflow-ephemeral-media'
  process.env.R2_PUBLIC_BASE_URL = 'https://media.laylaflow.test'
  requests = []
  _resetEphemeralMediaLifecycleForTesting()
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), method: String(init?.method || 'GET'), body: init?.body ? String(init.body) : '', headers: new Headers(init?.headers) })
    return new Response(null, { status: 200 })
  }) as typeof fetch
})

afterEach(() => {
  for (const key of envKeys) {
    const value = originalEnv[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  globalThis.fetch = originalFetch
  _resetEphemeralMediaLifecycleForTesting()
})

describe('24-hour ephemeral social media hosting', () => {
  test('applies a one-day temp lifecycle and uploads to temp/run_id with a public HTTPS URL', async () => {
    const staged = await stageEphemeralMediaSource('data:image/png;base64,iVBORw0KGgo=', 'run_123', 'image_url')
    expect(staged).toBeDefined()
    expect(staged?.url).toMatch(/^https:\/\/media\.laylaflow\.test\/temp\/run_123\//)
    expect(staged?.mimeType).toBe('image/png')
    expect(staged?.expiresAt).toBeTruthy()
    expect(requests).toHaveLength(2)
    expect(requests[0].url).toContain('lifecycle=')
    expect(requests[0].body).toContain('<Days>1</Days>')
    expect(requests[1].url).toContain('/temp/run_123/')
    expect(requests[1].method).toBe('PUT')
    expect(requests[1].headers.get('authorization')).toContain('AWS4-HMAC-SHA256')
  })

  test('collects private media streams and stages the resulting video bytes', async () => {
    async function* chunks() { yield new Uint8Array([1, 2]); yield new Uint8Array([3, 4]) }
    const staged = await stageEphemeralMediaSource({ stream: chunks(), mimeType: 'video/mp4', filename: 'clip.mp4' }, 'run_123', 'video')
    expect(staged?.mimeType).toBe('video/mp4')
    expect(staged?.sizeBytes).toBe(4)
    expect(staged?.key).toMatch(/\.mp4$/)
    expect(requests).toHaveLength(2)
  })

  test('leaves existing public media URLs unchanged without requiring R2 configuration', async () => {
    for (const key of envKeys) delete process.env[key]
    const result = await stageEphemeralMediaSource('https://cdn.example.test/photo.jpg', 'run_123', 'image_url')
    expect(result).toBeNull()
    expect(requests).toHaveLength(0)
  })

  test('rejects binary media when R2 is not configured instead of uploading without expiry', async () => {
    for (const key of envKeys) delete process.env[key]
    await expect(stageEphemeralMediaSource(Buffer.from('image'), 'run_123', 'image')).rejects.toMatchObject({ code: 'R2_MEDIA_NOT_CONFIGURED' })
    expect(requests).toHaveLength(0)
  })

  test('integration_action stages a binary image before validating and invoking the Instagram action', async () => {
    let captured: Record<string, unknown> | undefined
    const executor = createIntegrationActionExecutor({
      run: (async (_credentialId: string, _operation: string, input: Record<string, unknown>) => {
        captured = input
        return { data: { creation_id: 'container-1' }, error: null, retryable: false }
      }) as never,
      claimWrite: claimingLedger.claim,
      finishWrite: claimingLedger.finish,
    })
    const input: NodeExecutorInput = {
      node: {
        id: 'post-image',
        type: 'integration_action',
        data: {
          label: 'Publish Instagram image',
          integration: 'instagram',
          operation: 'create_media_container',
          credentialId: 'cred-1',
          input: { image: { base64: 'iVBORw0KGgo=', mimeType: 'image/png', filename: 'sample.png' }, caption: 'Caption' },
        },
      },
      context: {},
      orgId: 'org-1',
      projectId: 'project-1',
      executionId: 'run_123', nodeExecutionId: 'node-run_123',
    }
    const result = await executor.execute(input)
    expect(result.error).toBeUndefined()
    expect(String(captured?.image_url)).toMatch(/^https:\/\/media\.laylaflow\.test\/temp\/run_123\//)
    expect(captured?.image).toBeUndefined()
    expect(result.output.ephemeralMedia).toBeDefined()
    expect(result.output.socialPostDraft).toMatchObject({ platform: 'instagram', caption: 'Caption', accountId: 'cred-1' })
    expect(requests).toHaveLength(2)
  })
})
