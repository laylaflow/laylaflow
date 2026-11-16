import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (p: string) => readFileSync(p, 'utf8')

describe('user-controlled outbound requests use pinned safeFetch', () => {
  const registry = read('src/services/node-executor-registry.ts')
  const route = read('src/app/api/v1/custom-connectors/[id]/execute/route.ts')
  const orchestrator = read('src/services/ai-orchestrator.ts')
  const rag = read('src/services/rag-service.ts')

  test('HTTP node and custom connector node send via safeFetch', () => {
    expect(registry).toContain("from '@/lib/safe-fetch'")
    expect(registry).toContain('safeFetch(String(url)')
    expect(registry).toContain('safeFetch(url, init,')
  })

  test('custom connector execute route sends via safeFetch', () => {
    expect(route).toContain('safeFetch(requestUrl, init)')
    expect(route).not.toMatch(/\bawait fetch\(requestUrl/)
  })

  test('no raw fetch of a user-supplied URL remains in the HTTP/connector paths', () => {
    expect(registry).not.toMatch(/await fetch\(String\(url\)/)
    expect(registry).not.toMatch(/await fetch\(url, \{ \.\.\.init/)
  })

  test('ai-orchestrator provider requests go through safeFetch (DNS-rebinding closed)', () => {
    expect(orchestrator).toContain("from '@/lib/safe-fetch'")
    // The providerFetch helper sends every provider request via safeFetch.
    expect(orchestrator).toContain('await safeFetch(url, init, opts)')
    expect(orchestrator).not.toMatch(/\bawait fetch\(/)
  })

  test('rag-service embeddings go through safeFetch', () => {
    expect(rag).toContain("from '@/lib/safe-fetch'")
    expect(rag).toContain('await safeFetch(url, {')
    expect(rag).not.toMatch(/\bawait fetch\(/)
  })

  test('AI node provider fetches (OpenAI node and ai_agent node) go through safeFetch', () => {
    expect(registry).toContain('await safeFetch(endpoint, {')
    expect(registry).toContain('await safeFetch(url, {')
    // No raw fetch of a model-provider endpoint remains (the fixed gmail.googleapis.com
    // connector call is not a model provider and is out of scope here).
    expect(registry).not.toMatch(/await fetch\((endpoint|url)\b/)
    expect(registry).not.toMatch(/await fetch\('[^']*api\.openai\.com|await fetch\('[^']*api\.anthropic\.com|await fetch\('[^']*generativelanguage\.googleapis\.com/)
  })
})
