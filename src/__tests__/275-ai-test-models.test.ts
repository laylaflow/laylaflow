import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { supabaseAdmin } from '@/lib/db'
import { TEST_MODELS_MARKER } from '@/lib/ai-tier-constants'
import { resolveModelForStep } from '@/services/ai-tier-resolution'
import { normalizeExecutionTriggerData } from '@/services/execution-queue-routing'
import { createFakeDb, type Tables } from './session-route-fixture'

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

const run = (over: { provider?: string; stepModel?: string; tier?: unknown } = {}) => resolveModelForStep({
  orgId: 'org-a', provider: over.provider ?? 'anthropic', stepModel: over.stepModel ?? 'claude-opus-5-5', tier: over.tier,
  estimatedInputTokens: 1000, maxOutputTokens: 1000, testModels: true,
})

describe('cheaper-model test runs', () => {
  test('use the organization Fast model whatever the step asked for', async () => {
    tables.ai_model_tiers.push({ org_id: 'org-a', mapping: { anthropic: { fast: 'claude-haiku-5-5', reasoning: 'claude-opus-5-5' } } })
    expect(await run({ tier: 'reasoning' })).toEqual({ ok: true, model: 'claude-haiku-5-5', tier: 'fast', source: 'test' })
    expect(await run({})).toMatchObject({ model: 'claude-haiku-5-5', source: 'test' })
  })
  test('fall back to the suggested Fast model when the organization set none', async () => {
    expect(await run()).toMatchObject({ ok: true, model: 'claude-haiku-5-5', source: 'test' })
  })
  test('keep the step model when the policy forbids the Fast model', async () => {
    tables.ai_model_policies.push({ org_id: 'org-a', allowed_models: ['anthropic:claude-opus-5-5'], fallback_enabled: false, fallback_models: [], max_cost_per_request_microusd: null, allowed_embedding_models: null })
    expect(await run()).toEqual({ ok: true, model: 'claude-opus-5-5', tier: 'fast', source: 'step' })
  })
  test('leave providers without tiers alone', async () => {
    expect(await run({ provider: 'local', stepModel: 'my-model' })).toEqual({ ok: true, model: 'my-model', source: 'step' })
  })
  test('fail closed, retryable, when tier settings cannot be read', async () => {
    failTables.add('ai_model_tiers')
    expect(await run()).toMatchObject({ ok: false, code: 'AI_TIERS_UNAVAILABLE', retryable: true })
  })
  test('without the switch, behaviour is unchanged', async () => {
    const result = await resolveModelForStep({ orgId: 'org-a', provider: 'anthropic', stepModel: 'claude-opus-5-5', tier: undefined, estimatedInputTokens: 1000, maxOutputTokens: 1000 })
    expect(result).toEqual({ ok: true, model: 'claude-opus-5-5', source: 'step' })
  })
})

describe('the test marker cannot be forged', () => {
  test('only a manual run keeps it', () => {
    const data = { a: 1, [TEST_MODELS_MARKER]: true }
    for (const trigger of ['webhook', 'schedule', 'api', 'sub_workflow']) {
      const input = trigger === 'sub_workflow' ? { ...data, __laylaflow_subflow_depth: 1 } : data
      expect(normalizeExecutionTriggerData(trigger, input)).not.toHaveProperty(TEST_MODELS_MARKER)
    }
    expect(normalizeExecutionTriggerData('manual', data)).toHaveProperty(TEST_MODELS_MARKER, true)
  })
  test('the execute route strips caller input and only honours the switch for an app run', () => {
    const route = readFileSync('src/app/api/v1/workflows/[id]/execute/route.ts', 'utf8')
    expect(route).toContain('[TEST_MODELS_MARKER]: _ignored')
    expect(route).toContain("parsed.data.testModels === true && allowInactive")
    expect(route).toContain('Test models can only be used for a manual run from the app')
  })
})
