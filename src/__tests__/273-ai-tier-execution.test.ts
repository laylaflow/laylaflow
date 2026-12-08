import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { supabaseAdmin } from '@/lib/db'
import { readFileSync } from 'node:fs'
import { resolveModelForStep } from '@/services/ai-tier-resolution'
import { createFakeDb, type Tables } from './session-route-fixture'

// A step that asks for a tier runs the organization's model for that tier and the
// step's provider, never a model the organization's policy forbids.

const tables: Tables = {}
let failTables = new Set<string>()
const fake = createFakeDb(tables, { failure: table => (failTables.has(table) ? { message: 'database unavailable' } : null) })
const original = { from: (supabaseAdmin as any).from }

beforeAll(() => { ;(supabaseAdmin as any).from = fake.from })
afterAll(() => { ;(supabaseAdmin as any).from = original.from })
beforeEach(() => {
  for (const key of Object.keys(tables)) delete tables[key]
  Object.assign(tables, { ai_model_tiers: [], ai_model_policies: [] })
  failTables = new Set()
})

const run = (data: { tier?: unknown; stepModel?: string; provider?: string }) => resolveModelForStep({
  orgId: 'org-a', provider: data.provider ?? 'openai', stepModel: data.stepModel ?? 'gpt-4o', tier: data.tier,
  estimatedInputTokens: 1000, maxOutputTokens: 1000,
})
const setTiers = (mapping: Record<string, unknown>) => tables.ai_model_tiers.push({ org_id: 'org-a', mapping })

describe('resolving the model for a step', () => {
  test('a step with no tier keeps its own model and never reads tier settings', async () => {
    failTables.add('ai_model_tiers')
    expect(await run({})).toEqual({ ok: true, model: 'gpt-4o', source: 'step' })
  })

  test('a tier uses the organization model for that tier and the step provider', async () => {
    setTiers({ openai: { fast: 'gpt-4o-mini' } })
    expect(await run({ tier: 'fast' })).toEqual({ ok: true, model: 'gpt-4o-mini', tier: 'fast', source: 'tier' })
  })

  test('a tier the organization has not set keeps the step model and says so', async () => {
    setTiers({ anthropic: { fast: 'claude-haiku-5-5' } })
    expect(await run({ tier: 'fast' })).toEqual({ ok: true, model: 'gpt-4o', tier: 'fast', source: 'step' })
  })

  test('no tier settings at all keeps the step model', async () => {
    expect(await run({ tier: 'reasoning' })).toMatchObject({ ok: true, model: 'gpt-4o', source: 'step' })
  })

  test('a tier cannot reach a model the organization policy does not allow', async () => {
    setTiers({ openai: { fast: 'gpt-4o-mini' } })
    tables.ai_model_policies.push({ org_id: 'org-a', allowed_models: ['openai:gpt-4o'], fallback_enabled: false, fallback_models: [], max_cost_per_request_microusd: null, allowed_embedding_models: null })
    const result = await run({ tier: 'fast' })
    expect(result).toMatchObject({ ok: false, code: 'AI_MODEL_NOT_ALLOWED', retryable: false })
    expect((result as { message: string }).message).toContain('gpt-4o-mini')
  })

  test('a tier is allowed when the policy allows its model', async () => {
    setTiers({ openai: { fast: 'gpt-4o-mini' } })
    tables.ai_model_policies.push({ org_id: 'org-a', allowed_models: ['openai:gpt-4o-mini'], fallback_enabled: false, fallback_models: [], max_cost_per_request_microusd: null, allowed_embedding_models: null })
    expect(await run({ tier: 'fast' })).toMatchObject({ ok: true, model: 'gpt-4o-mini', source: 'tier' })
  })

  test('unreadable tier settings stop the step instead of running a different model', async () => {
    failTables.add('ai_model_tiers')
    expect(await run({ tier: 'fast' })).toMatchObject({ ok: false, code: 'AI_TIERS_UNAVAILABLE', retryable: true })
  })

  test('an invalid stored mapping is ignored, not trusted', async () => {
    setTiers({ openai: { fast: 'not-a-priced-model' } })
    expect(await run({ tier: 'fast' })).toMatchObject({ ok: true, model: 'gpt-4o', source: 'step' })
  })

  test('an unknown tier value is ignored', async () => {
    failTables.add('ai_model_tiers')
    expect(await run({ tier: 'turbo' })).toMatchObject({ ok: true, model: 'gpt-4o', source: 'step' })
  })
})

describe('the AI step uses the resolved model', () => {
  const source = readFileSync('src/services/node-executors/ai.ts', 'utf8')
  const agent = source.slice(source.indexOf('export const aiAgentExecutor'))

  test('resolves the tier before the provider address and request are built', () => {
    expect(agent.indexOf('resolveModelForStep(')).toBeGreaterThan(-1)
    expect(agent.indexOf('resolveModelForStep(')).toBeLessThan(agent.indexOf('const baseUrl'))
  })

  test('reports the tier and where the model came from in the output', () => {
    expect(agent.match(/modelTier: tierInfo\.tier, modelSource: tierInfo\.source/g)?.length).toBe(2)
  })

  test('a Chat Model step carries its tier onto the AI step', () => {
    expect(readFileSync('src/lib/sub-nodes.ts', 'utf8')).toContain("'modelTier'")
  })
})
