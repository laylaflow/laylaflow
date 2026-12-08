import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

describe('AI platform credential fallback policy', () => {
  test('workflow generation and explanation resolve project-scoped credentials', () => {
    const generate = readFileSync('src/app/api/v1/ai/workflows/generate/route.ts', 'utf8')
    const explain = readFileSync('src/app/api/v1/ai/workflows/explain/route.ts', 'utf8')
    expect(generate).toContain('resolveProjectOpenAiCredential({ orgId: ctx.orgId, projectId, credentialId })')
    expect(explain).toContain('resolveProjectOpenAiCredential({ orgId: ctx.orgId, projectId, credentialId })')
    expect(generate).not.toContain('process.env.OPENAI_API_KEY')
    expect(explain).not.toContain('process.env.OPENAI_API_KEY')
  })

  test('execution diagnosis resolves the execution project credential', () => {
    const diagnosis = readFileSync('src/services/execution-diagnosis.ts', 'utf8')
    const route = readFileSync('src/app/api/v1/ai/executions/debug/route.ts', 'utf8')
    expect(diagnosis).toContain('resolveProjectOpenAiCredential({ orgId: ctx.orgId, projectId, credentialId: input.credentialId })')
    expect(diagnosis).not.toContain('process.env.OPENAI_API_KEY')
    expect(route).toContain('credentialId })')
  })

  test('docs chat gates platform credentials and preserves local/static fallback', () => {
    const route = readFileSync('src/app/api/v1/docs/chat/route.ts', 'utf8')
    expect(route).toContain("process.env.ALLOW_PLATFORM_ENV_CREDENTIALS === 'true'")
    expect(route).toContain('LAYLAFLOW_LOCAL_AI_BASE_URL')
    expect(route).toContain('if (!session || (!localAiConfigured && !apiKey)) return staticAnswer()')
  })
})
