import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { describePolicy, extraEntries, formFromPolicy, payloadFromForm, type PolicyForm } from '@/lib/model-policy-form'
import { AiModelPolicyInputSchema, normalizeAiModelPolicy } from '@/services/ai-model-policy'
import { ROUTING_PROVIDERS } from '@/services/ai-routing'
import { listPricedChatModels } from '@/services/ai-pricing'
import { listAiEmbeddingModels } from '@/services/ai-model-catalog'

const catalog = listPricedChatModels().filter(m => ROUTING_PROVIDERS.has(m.provider))
const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')
const agentCatalog = catalog.filter(m => (m.laylaFlowCapabilities ?? []).includes('tools'))
const [a, b] = agentCatalog.map(m => `${m.provider}:${m.model}`)
const embeddingCatalog = listAiEmbeddingModels()
const form = (over: Partial<PolicyForm> = {}): PolicyForm => ({ restrict: false, allowed: [], extraAllowed: '', fallbackEnabled: false, fallback: [], ceilingUsd: '', restrictEmbeddings: false, embeddingModels: '', ...over })
const payload = (f: PolicyForm) => { const r = payloadFromForm(f, catalog, embeddingCatalog); if ('error' in r) throw new Error(r.error); return r.payload }

describe('model policy form helpers', () => {
  test('an empty form means no restriction, no fallback and no ceiling', () => {
    expect(payload(form())).toEqual({ allowedModels: null, fallbackEnabled: false, fallbackModels: [], maxCostPerRequestMicrousd: null, allowedEmbeddingModels: null })
  })
  test('restricting with nothing picked is an error, never an empty allowlist', () => {
    expect(payloadFromForm(form({ restrict: true }), catalog)).toHaveProperty('error')
  })
  test('unchecked fallback models are not sent when fallback is off', () => {
    expect(payload(form({ fallback: [b] })).fallbackModels).toEqual([])
  })
  test('fallback must be chosen, priced and allowed', () => {
    expect(payloadFromForm(form({ fallbackEnabled: true }), catalog)).toHaveProperty('error')
    expect(payloadFromForm(form({ fallbackEnabled: true, fallback: ['openai:not-priced-model'] }), catalog)).toHaveProperty('error')
    expect(payloadFromForm(form({ fallbackEnabled: true, fallback: ['openai:gpt-6-astra'] }), catalog)).toHaveProperty('error')
    expect(payloadFromForm(form({ restrict: true, allowed: [a], fallbackEnabled: true, fallback: [b] }), catalog)).toHaveProperty('error')
    expect(payload(form({ restrict: true, allowed: [a, b], fallbackEnabled: true, fallback: [b] })).fallbackModels).toEqual([b])
  })
  test('dollars convert to whole micro-dollars and bad ceilings are refused', () => {
    expect(payload(form({ ceilingUsd: '0.25' })).maxCostPerRequestMicrousd).toBe(250_000)
    for (const bad of ['0', '-1', 'abc', '2000000', '0.0000001']) expect(payloadFromForm(form({ ceilingUsd: bad }), catalog)).toHaveProperty('error')
  })
  test('extra entries are trimmed, lowercased, de-duplicated and validated', () => {
    expect(extraEntries(' OpenAI:My-Tune \nopenai:my-tune,openai:x ')).toEqual(['openai:my-tune', 'openai:x'])
    expect(payloadFromForm(form({ restrict: true, extraAllowed: 'nonsense' }), catalog)).toHaveProperty('error')
  })
  test('every payload the form accepts is accepted by the server rules, and loading then saving is stable', () => {
    const forms = [
      form(), form({ ceilingUsd: '1.5' }),
      form({ restrict: true, allowed: [a, b], fallbackEnabled: true, fallback: [b], ceilingUsd: '0.01' }),
      form({ restrict: true, allowed: [a], extraAllowed: 'openai:dev-model' }),
      form({ restrictEmbeddings: true, embeddingModels: 'openai:text-embedding-3-small\nopenai:text-embedding-ada-002' }),
    ]
    for (const f of forms) {
      const sent = payload(f)
      const parsed = AiModelPolicyInputSchema.safeParse(sent)
      expect(parsed.success).toBe(true)
      const normalized = normalizeAiModelPolicy(AiModelPolicyInputSchema.parse(sent))
      expect('policy' in normalized).toBe(true)
      if ('policy' in normalized) expect(payload(formFromPolicy(normalized.policy, catalog))).toEqual(normalized.policy)
    }
  })
  test('embedding restriction needs valid openai embedding models', () => {
    expect(payloadFromForm(form({ restrictEmbeddings: true, embeddingModels: '' }), catalog)).toHaveProperty('error')
    expect(payloadFromForm(form({ restrictEmbeddings: true, embeddingModels: 'openai:gpt-4o' }), catalog, embeddingCatalog)).toHaveProperty('error')
    expect(payloadFromForm(form({ restrictEmbeddings: true, embeddingModels: 'openai:text-embedding-3-large' }), catalog, embeddingCatalog)).not.toHaveProperty('error')
    expect(payload(form({ restrictEmbeddings: true, embeddingModels: 'OpenAI:text-embedding-3-small, openai:text-embedding-3-small' })).allowedEmbeddingModels).toEqual(['openai:text-embedding-3-small'])
    expect(payload(form()).allowedEmbeddingModels).toBeNull()
  })
  test('saved fallback models without adapter tool support are hidden and warned by the page', () => {
    const formState = formFromPolicy({ allowedModels: null, fallbackEnabled: true, fallbackModels: ['openai:gpt-6-astra'], maxCostPerRequestMicrousd: null, allowedEmbeddingModels: null }, catalog)
    expect(formState.fallback).toEqual([])
    expect(formState.fallbackEnabled).toBe(false)
    expect(read('src/components/settings/ai-model-policy-page.tsx')).toContain('Incompatible saved fallbacks')
  })
  test('plain-language summary', () => {
    expect(describePolicy(null)).toContain('server-enforced task capabilities and token limits still apply')
    expect(describePolicy({ allowedModels: [a], fallbackEnabled: true, fallbackModels: [b], maxCostPerRequestMicrousd: 250_000 })).toBe('1 model allowed · fallback to 1 model · any verified embedding model; knowledge-base tasks additionally require 1,536 dimensions · ceiling $0.25 per request')
  })
})

describe('model policy page wiring', () => {
  const page = read('src/components/settings/ai-model-policy-page.tsx')
  test('is reachable from the page type, the shell and an admin-only sidebar entry', () => {
    expect(read('src/lib/types.ts')).toContain("'ai-model-policy'")
    expect(read('src/components/layout/app-shell.tsx')).toContain("case 'ai-model-policy'")
    const sidebar = read('src/components/layout/sidebar.tsx')
    expect(sidebar).toContain("page: 'ai-model-policy'")
    expect(sidebar).toMatch(/item\.page === 'ai-model-policy'\) && user\?\.role !== 'owner'/)
  })
  test('uses the policy route with real actions, locks controls for non-admins and confirms removal', () => {
    for (const call of ["'/api/v1/ai/model-policy'", 'api.put(', 'api.delete(', 'window.confirm(', 'payloadFromForm(']) expect(page).toContain(call)
    expect(page).toContain('!isAdmin || busy || loading')
    expect(page).toContain('Verified model capability catalog')
    expect(page).toContain('Enforced per-task constraints')
    expect(page).toContain('knowledge-base compatible')
    expect(page).toContain('{isAdmin && (')
    expect(page).not.toContain('dangerouslySetInnerHTML')
  })
})
